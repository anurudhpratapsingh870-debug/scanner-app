import {
  DEFAULT_ADJUSTMENTS,
  type FilterPreset,
  type ImageAdjustments,
  type QuadPoints,
  type SpineSide,
} from '../types/document';
import { applyFilterAndAdjustments } from './imageProcessor';
import {
  applyHomography,
  buildCoonsPatchMesh16x16,
  computeHomography,
  hasCurvedEdges,
} from './perspective';

/**
 * Background Web Worker + Transferable ArrayBuffer pixel & geometry processor.
 * Runs BOTH:
 * 1. Off-main-thread planar homography + 16x16 Coons-patch curved mesh dewarping + rotation (`op: 'warp'`),
 * 2. Off-main-thread 11-preset filters + Multi-Scale Morphological harsh-shadow removal + 3-stage de-blur (`op: 'filter'`).
 * Zero UI main-thread freeze on budget phones and 50-100 page batches.
 */
const WORKER_SCRIPT = `
function clampByte(v) {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function imageDataToGrayscale(data, width, height) {
  const gray = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    gray[i] = Math.round(0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]);
  }
  return gray;
}

function buildIntegralImage(gray, width, height) {
  const integral = new Float64Array((width + 1) * (height + 1));
  const stride = width + 1;
  for (let y = 1; y <= height; y++) {
    let rowSum = 0;
    const gRow = (y - 1) * width;
    const iRow = y * stride;
    const prevRow = (y - 1) * stride;
    for (let x = 1; x <= width; x++) {
      rowSum += gray[gRow + x - 1];
      integral[iRow + x] = integral[prevRow + x] + rowSum;
    }
  }
  return integral;
}

function getBoxMean(integral, width, height, cx, cy, radius) {
  const x1 = Math.max(0, cx - radius);
  const y1 = Math.max(0, cy - radius);
  const x2 = Math.min(width, cx + radius + 1);
  const y2 = Math.min(height, cy + radius + 1);
  const stride = width + 1;
  const sum =
    integral[y2 * stride + x2] -
    integral[y1 * stride + x2] -
    integral[y2 * stride + x1] +
    integral[y1 * stride + x1];
  return sum / Math.max(1, (x2 - x1) * (y2 - y1));
}

function computeMorphologicalMaxEnvelope(gray, width, height, radius) {
  const r = Math.max(2, Math.min(24, radius));
  const horiz = new Uint8Array(width * height);
  const out = new Uint8Array(width * height);
  const dqIdx = new Int32Array(Math.max(width, height));

  for (let y = 0; y < height; y++) {
    const row = y * width;
    let head = 0, tail = 0;
    for (let x = 0; x < width + r; x++) {
      if (x < width) {
        const val = gray[row + x];
        while (tail > head && gray[row + dqIdx[tail - 1]] <= val) tail--;
        dqIdx[tail++] = x;
      }
      const outX = x - r;
      if (outX >= 0) {
        while (head < tail && dqIdx[head] < outX - r) head++;
        horiz[row + outX] = gray[row + dqIdx[head]];
      }
    }
  }

  for (let x = 0; x < width; x++) {
    let head = 0, tail = 0;
    for (let y = 0; y < height + r; y++) {
      if (y < height) {
        const val = horiz[y * width + x];
        while (tail > head && horiz[dqIdx[tail - 1] * width + x] <= val) tail--;
        dqIdx[tail++] = y;
      }
      const outY = y - r;
      if (outY >= 0) {
        while (head < tail && dqIdx[head] < outY - r) head++;
        out[outY * width + x] = horiz[dqIdx[head] * width + x];
      }
    }
  }

  return out;
}

function runWarpJob(payload) {
  const { jobId, srcBuffer, rw, rh, outW, outH, Hinv, coonsMeshFlat, divs, rotation } = payload;
  const srcData = new Uint8ClampedArray(srcBuffer);
  const warped = new Uint8ClampedArray(outW * outH * 4);
  const invOutW = 1 / Math.max(1, outW - 1);
  const invOutH = 1 / Math.max(1, outH - 1);
  const meshStride = divs + 1;

  for (let y = 0; y < outH; y++) {
    const v = y * invOutH;
    const vf = v * divs;
    const r0 = Math.min(divs - 1, Math.floor(vf));
    const tv = vf - r0;
    const tv1 = 1 - tv;

    for (let x = 0; x < outW; x++) {
      let sx, sy;
      if (coonsMeshFlat) {
        const u = x * invOutW;
        const uf = u * divs;
        const c0 = Math.min(divs - 1, Math.floor(uf));
        const tu = uf - c0;
        const tu1 = 1 - tu;

        const i00 = (r0 * meshStride + c0) * 2;
        const i10 = (r0 * meshStride + c0 + 1) * 2;
        const i01 = ((r0 + 1) * meshStride + c0) * 2;
        const i11 = ((r0 + 1) * meshStride + c0 + 1) * 2;

        const mw00 = tu1 * tv1;
        const mw10 = tu * tv1;
        const mw01 = tu1 * tv;
        const mw11 = tu * tv;

        sx = coonsMeshFlat[i00] * mw00 + coonsMeshFlat[i10] * mw10 + coonsMeshFlat[i01] * mw01 + coonsMeshFlat[i11] * mw11;
        sy = coonsMeshFlat[i00 + 1] * mw00 + coonsMeshFlat[i10 + 1] * mw10 + coonsMeshFlat[i01 + 1] * mw01 + coonsMeshFlat[i11 + 1] * mw11;
      } else {
        const denom = Hinv[6] * x + Hinv[7] * y + Hinv[8];
        if (Math.abs(denom) < 1e-12) {
          sx = x; sy = y;
        } else {
          sx = (Hinv[0] * x + Hinv[1] * y + Hinv[2]) / denom;
          sy = (Hinv[3] * x + Hinv[4] * y + Hinv[5]) / denom;
        }
      }

      const dstIdx = (y * outW + x) * 4;
      if (sx < 0 || sy < 0 || sx >= rw - 1 || sy >= rh - 1) {
        const cx = Math.max(0, Math.min(rw - 1, Math.round(sx)));
        const cy = Math.max(0, Math.min(rh - 1, Math.round(sy)));
        const si = (cy * rw + cx) * 4;
        warped[dstIdx] = srcData[si];
        warped[dstIdx + 1] = srcData[si + 1];
        warped[dstIdx + 2] = srcData[si + 2];
        warped[dstIdx + 3] = 255;
        continue;
      }

      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const fx = sx - x0;
      const fy = sy - y0;
      const fx1 = 1 - fx;
      const fy1 = 1 - fy;

      const s00 = (y0 * rw + x0) * 4;
      const s10 = s00 + 4;
      const s01 = s00 + rw * 4;
      const s11 = s01 + 4;

      const w00 = fx1 * fy1;
      const w10 = fx * fy1;
      const w01 = fx1 * fy;
      const w11 = fx * fy;

      warped[dstIdx] = srcData[s00] * w00 + srcData[s10] * w10 + srcData[s01] * w01 + srcData[s11] * w11;
      warped[dstIdx + 1] = srcData[s00 + 1] * w00 + srcData[s10 + 1] * w10 + srcData[s01 + 1] * w01 + srcData[s11 + 1] * w11;
      warped[dstIdx + 2] = srcData[s00 + 2] * w00 + srcData[s10 + 2] * w10 + srcData[s01 + 2] * w01 + srcData[s11 + 2] * w11;
      warped[dstIdx + 3] = 255;
    }
  }

  if (rotation === 0) {
    self.postMessage({ jobId, buffer: warped.buffer, width: outW, height: outH }, [warped.buffer]);
    return;
  }

  const swap = rotation === 90 || rotation === 270;
  const finalW = swap ? outH : outW;
  const finalH = swap ? outW : outH;
  const rotated = new Uint8ClampedArray(finalW * finalH * 4);

  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      let dx, dy;
      if (rotation === 90) {
        dx = outH - 1 - y;
        dy = x;
      } else if (rotation === 180) {
        dx = outW - 1 - x;
        dy = outH - 1 - y;
      } else {
        dx = y;
        dy = outW - 1 - x;
      }
      const si = (y * outW + x) * 4;
      const di = (dy * finalW + dx) * 4;
      rotated[di] = warped[si];
      rotated[di + 1] = warped[si + 1];
      rotated[di + 2] = warped[si + 2];
      rotated[di + 3] = 255;
    }
  }

  self.postMessage({ jobId, buffer: rotated.buffer, width: finalW, height: finalH }, [rotated.buffer]);
}

function applyFineDeskewRotation(rgba, width, height, angleDeg) {
  if (!Number.isFinite(angleDeg) || Math.abs(angleDeg) < 0.05) return rgba;
  const clamped = Math.max(-15, Math.min(15, angleDeg));
  const rad = (clamped * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);
  const cx = (width - 1) * 0.5;
  const cy = (height - 1) * 0.5;

  let br = 0, bg = 0, bb = 0, bc = 0;
  const stepX = Math.max(1, Math.floor(width / 24));
  const stepY = Math.max(1, Math.floor(height / 24));
  for (let x = 0; x < width; x += stepX) {
    const t = x * 4;
    const b = ((height - 1) * width + x) * 4;
    br += rgba[t] + rgba[b];
    bg += rgba[t + 1] + rgba[b + 1];
    bb += rgba[t + 2] + rgba[b + 2];
    bc += 2;
  }
  for (let y = 0; y < height; y += stepY) {
    const l = y * width * 4;
    const r = (y * width + (width - 1)) * 4;
    br += rgba[l] + rgba[r];
    bg += rgba[l + 1] + rgba[r + 1];
    bb += rgba[l + 2] + rgba[r + 2];
    bc += 2;
  }
  const fillR = bc > 0 ? Math.round(br / bc) : 250;
  const fillG = bc > 0 ? Math.round(bg / bc) : 250;
  const fillB = bc > 0 ? Math.round(bb / bc) : 250;

  const out = new Uint8ClampedArray(rgba.length);
  for (let y = 0; y < height; y++) {
    const dy = y - cy;
    for (let x = 0; x < width; x++) {
      const dx = x - cx;
      const sx = dx * cosA + dy * sinA + cx;
      const sy = -dx * sinA + dy * cosA + cy;
      const dst = (y * width + x) * 4;
      if (sx < 0 || sy < 0 || sx >= width - 1 || sy >= height - 1) {
        out[dst] = fillR;
        out[dst + 1] = fillG;
        out[dst + 2] = fillB;
        out[dst + 3] = 255;
        continue;
      }
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const fx = sx - x0;
      const fy = sy - y0;
      const fx1 = 1 - fx;
      const fy1 = 1 - fy;
      const i00 = (y0 * width + x0) * 4;
      const i10 = i00 + 4;
      const i01 = i00 + width * 4;
      const i11 = i01 + 4;
      const w00 = fx1 * fy1;
      const w10 = fx * fy1;
      const w01 = fx1 * fy;
      const w11 = fx * fy;
      out[dst] = clampByte(rgba[i00] * w00 + rgba[i10] * w10 + rgba[i01] * w01 + rgba[i11] * w11);
      out[dst + 1] = clampByte(rgba[i00 + 1] * w00 + rgba[i10 + 1] * w10 + rgba[i01 + 1] * w01 + rgba[i11 + 1] * w11);
      out[dst + 2] = clampByte(rgba[i00 + 2] * w00 + rgba[i10 + 2] * w10 + rgba[i01 + 2] * w01 + rgba[i11 + 2] * w11);
      out[dst + 3] = 255;
    }
  }
  return out;
}

function applySpecularGlareReduction(rgba, width, height, strength) {
  const s = Math.max(0, Math.min(100, strength)) / 100;
  if (s <= 0.02 || width < 4 || height < 4) return rgba;
  const lum = new Uint8Array(width * height);
  const sat = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < lum.length; i++, p += 4) {
    const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
    lum[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    sat[i] = Math.max(r, g, b) - Math.min(r, g, b);
  }
  const stride = width + 1;
  const intLum = buildIntegralImage(lum, width, height);
  const intR = new Float64Array(stride * (height + 1));
  const intG = new Float64Array(stride * (height + 1));
  const intB = new Float64Array(stride * (height + 1));
  for (let y = 1; y <= height; y++) {
    let sr = 0, sg = 0, sb = 0;
    const row = (y - 1) * width;
    const ir = y * stride;
    const pr = (y - 1) * stride;
    for (let x = 1; x <= width; x++) {
      const p = (row + x - 1) * 4;
      sr += rgba[p];
      sg += rgba[p + 1];
      sb += rgba[p + 2];
      intR[ir + x] = intR[pr + x] + sr;
      intG[ir + x] = intG[pr + x] + sg;
      intB[ir + x] = intB[pr + x] + sb;
    }
  }

  const radius = Math.max(10, Math.min(40, Math.round(Math.min(width, height) * 0.045)));
  const out = new Uint8ClampedArray(rgba);
  for (let y = 0; y < height; y++) {
    const y1 = Math.max(0, y - radius);
    const y2 = Math.min(height, y + radius + 1);
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const pxLum = lum[idx];
      if (pxLum < 208) continue;
      const pxSat = sat[idx];
      if (pxSat > 46) continue;
      const x1 = Math.max(0, x - radius);
      const x2 = Math.min(width, x + radius + 1);
      const area = Math.max(1, (x2 - x1) * (y2 - y1));
      const localLum =
        (intLum[y2 * stride + x2] - intLum[y1 * stride + x2] - intLum[y2 * stride + x1] + intLum[y1 * stride + x1]) / area;
      const excess = pxLum - localLum;
      if (excess <= 10) continue;
      const brightFactor = Math.min(1, (pxLum - 208) / 44);
      const desatFactor = Math.min(1, (46 - pxSat) / 38);
      const excessFactor = Math.min(1, (excess - 10) / 52);
      const mask = brightFactor * desatFactor * excessFactor * s;
      if (mask <= 0.01) continue;
      const localR = (intR[y2 * stride + x2] - intR[y1 * stride + x2] - intR[y2 * stride + x1] + intR[y1 * stride + x1]) / area;
      const localG = (intG[y2 * stride + x2] - intG[y1 * stride + x2] - intG[y2 * stride + x1] + intG[y1 * stride + x1]) / area;
      const localB = (intB[y2 * stride + x2] - intB[y1 * stride + x2] - intB[y2 * stride + x1] + intB[y1 * stride + x1]) / area;
      const p = idx * 4;
      const targetR = localR + (rgba[p] - localR) * (1 - 0.72 * mask);
      const targetG = localG + (rgba[p + 1] - localG) * (1 - 0.72 * mask);
      const targetB = localB + (rgba[p + 2] - localB) * (1 - 0.72 * mask);
      const chromaBoost = 1 + 0.18 * mask;
      const meanT = (targetR + targetG + targetB) / 3;
      out[p] = clampByte(meanT + (targetR - meanT) * chromaBoost);
      out[p + 1] = clampByte(meanT + (targetG - meanT) * chromaBoost);
      out[p + 2] = clampByte(meanT + (targetB - meanT) * chromaBoost);
    }
  }
  return out;
}

function buildIntegralFloat64W(src, width, height) {
  const stride = width + 1;
  const integral = new Float64Array(stride * (height + 1));
  for (let y = 1; y <= height; y++) {
    let rowSum = 0;
    const sRow = (y - 1) * width;
    const curRow = y * stride;
    const prevRow = (y - 1) * stride;
    for (let x = 1; x <= width; x++) {
      rowSum += src[sRow + x - 1];
      integral[curRow + x] = integral[prevRow + x] + rowSum;
    }
  }
  return integral;
}

function rectMeanW(integral, width, height, x, y, rx, ry) {
  const x1 = Math.max(0, x - rx);
  const y1 = Math.max(0, y - ry);
  const x2 = Math.min(width, x + rx + 1);
  const y2 = Math.min(height, y + ry + 1);
  const stride = width + 1;
  const sum = integral[y2 * stride + x2] - integral[y1 * stride + x2] - integral[y2 * stride + x1] + integral[y1 * stride + x1];
  return sum / Math.max(1, (x2 - x1) * (y2 - y1));
}

function computeMorphMinW(gray, width, height, radius) {
  const r = Math.max(2, Math.min(20, radius));
  const horiz = new Uint8Array(width * height);
  const out = new Uint8Array(width * height);
  const dqIdx = new Int32Array(Math.max(width, height));
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let head = 0, tail = 0;
    for (let x = 0; x < width + r; x++) {
      if (x < width) {
        const val = gray[row + x];
        while (tail > head && gray[row + dqIdx[tail - 1]] >= val) tail--;
        dqIdx[tail++] = x;
      }
      const outX = x - r;
      if (outX >= 0) {
        while (head < tail && dqIdx[head] < outX - r) head++;
        horiz[row + outX] = gray[row + dqIdx[head]];
      }
    }
  }
  for (let x = 0; x < width; x++) {
    let head = 0, tail = 0;
    for (let y = 0; y < height + r; y++) {
      if (y < height) {
        const val = horiz[y * width + x];
        while (tail > head && horiz[dqIdx[tail - 1] * width + x] >= val) tail--;
        dqIdx[tail++] = y;
      }
      const outY = y - r;
      if (outY >= 0) {
        while (head < tail && dqIdx[head] < outY - r) head++;
        out[outY * width + x] = horiz[dqIdx[head] * width + x];
      }
    }
  }
  return out;
}

function applyFingerEdgeRemovalW(rgba, width, height, strength) {
  const s = Math.max(0, Math.min(100, strength)) / 100;
  if (s <= 0.02 || width < 16 || height < 16) return rgba;
  const total = width * height;
  const maxBandX = Math.max(8, Math.round(width * (0.14 + 0.1 * s)));
  const maxBandY = Math.max(8, Math.round(height * (0.14 + 0.1 * s)));
  // Estimate interior paper white (central 60%) for von Kries white-balance normalization
  const ix0 = Math.floor(width * 0.2), ix1 = Math.ceil(width * 0.8);
  const iy0 = Math.floor(height * 0.2), iy1 = Math.ceil(height * 0.8);
  const sampleStep = Math.max(1, Math.floor(Math.min(width, height) / 48));
  let wpR = 0, wpG = 0, wpB = 0, wpC = 0;
  for (let y = iy0; y < iy1; y += sampleStep) {
    const row = y * width;
    for (let x = ix0; x < ix1; x += sampleStep) {
      const p = (row + x) * 4;
      const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      if (lum > 140 && chroma < 58) { wpR += r; wpG += g; wpB += b; wpC++; }
    }
  }
  const paperR = wpC >= 8 ? wpR / wpC : 240;
  const paperG = wpC >= 8 ? wpG / wpC : 240;
  const paperB = wpC >= 8 ? wpB / wpC : 240;
  const paperLum = 0.299 * paperR + 0.587 * paperG + 0.114 * paperB;
  const gainR = Math.max(0.72, Math.min(1.48, 240 / Math.max(85, paperR)));
  const gainG = Math.max(0.72, Math.min(1.48, 240 / Math.max(85, paperG)));
  const gainB = Math.max(0.72, Math.min(1.48, 240 / Math.max(85, paperB)));

  const skinCand = new Uint8Array(total);
  const darkCand = new Uint8Array(total);
  const cbLo = 72 - Math.round(6 * s);
  const cbHi = 132 + Math.round(6 * s);
  const crLo = 129 - Math.round(6 * s);
  const crHi = 182 + Math.round(7 * s);
  for (let y = 0; y < height; y++) {
    const inY = y < maxBandY || y >= height - maxBandY;
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (!inY && x >= maxBandX && x < width - maxBandX) continue;
      const p = (row + x) * 4;
      const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
      const rawLum = 0.299 * r + 0.587 * g + 0.114 * b;
      const nr = Math.min(255, r * gainR);
      const ng = Math.min(255, g * gainG);
      const nb = Math.min(255, b * gainB);
      const nLum = 0.299 * nr + 0.587 * ng + 0.114 * nb;
      if (nLum > 238) continue;
      const cb = 128 - 0.168736 * nr - 0.331264 * ng + 0.5 * nb;
      const cr = 128 + 0.5 * nr - 0.418688 * ng - 0.081312 * nb;
      const nChroma = Math.max(nr, ng, nb) - Math.min(nr, ng, nb);
      const isYCbCrSkin = cb >= cbLo && cb <= cbHi && cr >= crLo && cr <= crHi;
      const isWarmLightToMedium = nLum >= 58 && nr >= ng - 6 && nr >= nb + 8 && nChroma >= 11 && (nr - nb) >= 10;
      const isDeepMelaninSkin = nLum >= 22 && nLum < 96 && nr >= ng - 3 && nr >= nb + 4 && nChroma >= 6 && cr >= 129 && cb <= 131;
      if (isYCbCrSkin && (isWarmLightToMedium || isDeepMelaninSkin)) {
        skinCand[row + x] = 1;
      } else if (nLum < 120 && (paperLum - rawLum) > 52 && nChroma < 48) {
        darkCand[row + x] = 1;
      }
    }
  }
  for (let y = 2; y < height - 2; y++) {
    const inY = y < maxBandY || y >= height - maxBandY;
    const row = y * width;
    for (let x = 2; x < width - 2; x++) {
      if (!inY && x >= maxBandX && x < width - maxBandX) continue;
      if (!darkCand[row + x] || skinCand[row + x]) continue;
      let solidCount = 0;
      for (let dy = -2; dy <= 2; dy++) {
        const rr = (y + dy) * width;
        for (let dx = -2; dx <= 2; dx++) {
          if (darkCand[rr + x + dx] || skinCand[rr + x + dx]) solidCount++;
        }
      }
      if (solidCount >= 17) skinCand[row + x] = 1;
    }
  }
  const fingerMask = new Uint8Array(total);
  const queue = new Int32Array(total);
  let qHead = 0, qTail = 0;
  const seedMargin = Math.max(2, Math.min(6, Math.round(Math.min(width, height) * 0.015)));
  const enq = (idx) => { if (skinCand[idx] && !fingerMask[idx]) { fingerMask[idx] = 1; queue[qTail++] = idx; } };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < seedMargin; x++) { enq(y * width + x); enq(y * width + (width - 1 - x)); }
  }
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < seedMargin; y++) { enq(y * width + x); enq((height - 1 - y) * width + x); }
  }
  while (qHead < qTail) {
    const idx = queue[qHead++];
    const x = idx % width, y = (idx - x) / width;
    if (x > 0 && skinCand[idx - 1] && !fingerMask[idx - 1]) { fingerMask[idx - 1] = 1; queue[qTail++] = idx - 1; }
    if (x + 1 < width && skinCand[idx + 1] && !fingerMask[idx + 1]) { fingerMask[idx + 1] = 1; queue[qTail++] = idx + 1; }
    if (y > 0 && skinCand[idx - width] && !fingerMask[idx - width]) { fingerMask[idx - width] = 1; queue[qTail++] = idx - width; }
    if (y + 1 < height && skinCand[idx + width] && !fingerMask[idx + width]) { fingerMask[idx + width] = 1; queue[qTail++] = idx + width; }
  }
  if (qTail < Math.max(24, Math.floor(total * 0.0012))) return rgba;
  const dilateR = Math.max(2, Math.min(5, Math.round(2 + s * 3)));
  const featherR = dilateR + 3;
  const sampleMaxDist = featherR + 6;
  const distMap = new Uint8Array(total);
  distMap.fill(255);
  qHead = 0; qTail = 0;
  for (let i = 0; i < total; i++) { if (fingerMask[i]) { distMap[i] = 0; queue[qTail++] = i; } }
  let pr = 0, pg = 0, pb = 0, pc = 0;
  while (qHead < qTail) {
    const idx = queue[qHead++];
    const d = distMap[idx];
    if (d >= sampleMaxDist) continue;
    const nd = d + 1;
    const x = idx % width, y = (idx - x) / width;
    const ns = [x > 0 ? idx - 1 : -1, x + 1 < width ? idx + 1 : -1, y > 0 ? idx - width : -1, y + 1 < height ? idx + width : -1];
    for (let k = 0; k < 4; k++) {
      const ni = ns[k];
      if (ni < 0 || distMap[ni] <= nd) continue;
      distMap[ni] = nd;
      queue[qTail++] = ni;
      if (nd > dilateR + 1 && nd <= sampleMaxDist) {
        const p = ni * 4;
        const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const chroma = Math.max(r, g, b) - Math.min(r, g, b);
        if (lum > 155 && chroma < 38) { pr += r; pg += g; pb += b; pc++; }
      }
    }
  }
  const fillR = pc > 15 ? pr / pc : 248;
  const fillG = pc > 15 ? pg / pc : 248;
  const fillB = pc > 15 ? pb / pc : 248;
  const out = new Uint8ClampedArray(rgba);
  for (let i = 0; i < total; i++) {
    const d = distMap[i];
    if (d > featherR) continue;
    const p = i * 4;
    let alpha = Math.min(1, 0.72 + 0.28 * s);
    if (d > dilateR) {
      const t = 1 - (d - dilateR) / Math.max(1, featherR - dilateR + 1);
      alpha *= t * t * (3 - 2 * t);
    }
    out[p] = clampByte(rgba[p] * (1 - alpha) + fillR * alpha);
    out[p + 1] = clampByte(rgba[p + 1] * (1 - alpha) + fillG * alpha);
    out[p + 2] = clampByte(rgba[p + 2] * (1 - alpha) + fillB * alpha);
  }
  return out;
}

function applyMoireRemovalW(rgba, width, height, strength) {
  const s = Math.max(0, Math.min(100, strength)) / 100;
  if (s <= 0.02 || width < 8 || height < 8) return rgba;
  const total = width * height;
  const Y = new Float32Array(total), Cb = new Float32Array(total), Cr = new Float32Array(total);
  for (let i = 0, p = 0; i < total; i++, p += 4) {
    const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
    Y[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    Cb[i] = -0.168736 * r - 0.331264 * g + 0.5 * b;
    Cr[i] = 0.5 * r - 0.418688 * g - 0.081312 * b;
  }
  const intCb = buildIntegralFloat64W(Cb, width, height);
  const intCr = buildIntegralFloat64W(Cr, width, height);
  const chromaR = Math.max(2, Math.min(8, Math.round(2 + s * 6)));
  const outCb = new Float32Array(total), outCr = new Float32Array(total);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const idx = row + x;
      const mCb = rectMeanW(intCb, width, height, x, y, chromaR, chromaR);
      const mCr = rectMeanW(intCr, width, height, x, y, chromaR, chromaR);
      const dev = Math.hypot(Cb[idx] - mCb, Cr[idx] - mCr);
      const smoothMix = Math.min(0.95, s * (0.65 + Math.min(0.35, dev / 32)));
      const neutralPull = Math.min(0.7, s * 0.65 * Math.min(1, dev / 18));
      outCb[idx] = (Cb[idx] * (1 - smoothMix) + mCb * smoothMix) * (1 - neutralPull);
      outCr[idx] = (Cr[idx] * (1 - smoothMix) + mCr * smoothMix) * (1 - neutralPull);
    }
  }
  const outY = new Float32Array(Y);
  const gridStrength = s * 0.82;
  for (let y = 2; y < height - 2; y++) {
    const row = y * width;
    for (let x = 2; x < width - 2; x++) {
      const idx = row + x;
      const yc = Y[idx], yl = Y[idx - 1], yr = Y[idx + 1], yu = Y[idx - width], yd = Y[idx + width];
      let targetY = yc, weight = 0;
      if ((yc - yl) * (yc - yr) > 4) {
        const avgH = 0.5 * (yl + yr);
        const oscH = Math.abs(yc - avgH);
        const p2H = Math.abs(yc - 0.5 * (Y[idx - 2] + Y[idx + 2]));
        if (oscH > 2 && p2H < oscH * 1.15) { targetY = avgH; weight = Math.min(1, oscH / 28) * gridStrength; }
      }
      if ((yc - yu) * (yc - yd) > 4) {
        const avgV = 0.5 * (yu + yd);
        const oscV = Math.abs(yc - avgV);
        const p2V = Math.abs(yc - 0.5 * (Y[idx - width * 2] + Y[idx + width * 2]));
        if (oscV > 2 && p2V < oscV * 1.15) {
          const wV = Math.min(1, oscV / 28) * gridStrength;
          if (wV > weight) { targetY = avgV; weight = wV; }
        }
      }
      if (weight > 0.01) outY[idx] = yc * (1 - weight) + targetY * weight;
    }
  }
  const out = new Uint8ClampedArray(rgba.length);
  for (let i = 0, p = 0; i < total; i++, p += 4) {
    const yv = outY[i], cb = outCb[i], cr = outCr[i];
    out[p] = clampByte(yv + 1.402 * cr);
    out[p + 1] = clampByte(yv - 0.344136 * cb - 0.714136 * cr);
    out[p + 2] = clampByte(yv + 1.772 * cb);
    out[p + 3] = 255;
  }
  return out;
}

function applyFoldCreaseFlatteningW(rgba, width, height, strength) {
  const s = Math.max(0, Math.min(100, strength)) / 100;
  if (s <= 0.02 || width < 16 || height < 16) return rgba;
  const total = width * height;
  const gray = imageDataToGrayscale(rgba, width, height);
  const textErodeR = Math.max(3, Math.min(7, Math.round(Math.min(width, height) * 0.028)));
  const paperEnv = computeMorphologicalMaxEnvelope(gray, width, height, textErodeR);
  const hist = new Int32Array(256);
  for (let i = 0; i < total; i++) hist[paperEnv[i]]++;
  let acc = 0, paperRef = 240;
  const target85 = Math.floor(total * 0.85);
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= target85) { paperRef = Math.max(175, Math.min(252, v)); break; } }
  const intEnv = buildIntegralFloat64W(paperEnv, width, height);
  const longR = Math.max(12, Math.min(44, Math.round(Math.min(width, height) * 0.09)));
  const out = new Uint8ClampedArray(rgba);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const idx = row + x, p = idx * 4, lum = gray[idx];
      const hStrip = rectMeanW(intEnv, width, height, x, y, longR, 0);
      const vStrip = rectMeanW(intEnv, width, height, x, y, 0, longR);
      const wide = rectMeanW(intEnv, width, height, x, y, longR, longR);
      const refTop = Math.max(wide, paperRef);
      const hDip = Math.max(0, refTop - hStrip);
      const vDip = Math.max(0, refTop - vStrip);
      const maxDip = Math.max(hDip, vDip);
      if (maxDip < 4) continue;
      const creaseBg = hDip >= vDip ? hStrip : vStrip;
      const rawGain = Math.min(2.15, paperRef / Math.max(70, creaseBg));
      const dipConf = Math.min(1, (maxDip - 3) / 16);
      const inkRatio = lum / Math.max(40, creaseBg);
      const inkW = inkRatio < 0.55 ? 0.08 : inkRatio < 0.82 ? 0.55 : 1.0;
      const gain = 1 + (rawGain - 1) * s * dipConf * inkW;
      out[p] = clampByte(rgba[p] * gain);
      out[p + 1] = clampByte(rgba[p + 1] * gain);
      out[p + 2] = clampByte(rgba[p + 2] * gain);
    }
  }
  return out;
}

function applyBleedThroughSuppressionW(rgba, width, height, strength) {
  const s = Math.max(0, Math.min(100, strength)) / 100;
  if (s <= 0.02 || width < 8 || height < 8) return rgba;
  const total = width * height;
  const gray = imageDataToGrayscale(rgba, width, height);
  const intGray = buildIntegralFloat64W(gray, width, height);
  const bgR = Math.max(10, Math.min(34, Math.round(Math.min(width, height) * 0.045)));
  const hist = new Int32Array(256);
  for (let i = 0; i < total; i++) hist[gray[i]]++;
  let acc = 0, globalInkFloor = 35;
  const target2 = Math.max(1, Math.floor(total * 0.02));
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= target2) { globalInkFloor = Math.min(80, v); break; } }
  const bleedCeil = 0.24 + 0.24 * s;
  const out = new Uint8ClampedArray(rgba);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const idx = row + x, p = idx * 4;
      const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2], lum = gray[idx];
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      if (chroma > 36) continue;
      const localBg = Math.max(120, rectMeanW(intGray, width, height, x, y, bgR, bgR));
      if (lum >= localBg - 3) continue;
      const relDensity = (localBg - lum) / Math.max(90, localBg - globalInkFloor);
      if (relDensity >= bleedCeil + 0.12) continue;
      const gx = x > 0 && x + 1 < width ? Math.abs(gray[idx + 1] - gray[idx - 1]) : 0;
      const gy = y > 0 && y + 1 < height ? Math.abs(gray[idx + width] - gray[idx - width]) : 0;
      const grad = 0.5 * (gx + gy);
      const softness = grad > 72 ? Math.max(0.2, 1 - (grad - 72) / 90) : 1;
      const dFactor = relDensity <= bleedCeil ? 1 : Math.max(0, 1 - (relDensity - bleedCeil) / 0.12);
      const cProt = Math.max(0, 1 - chroma / 38);
      const alpha = Math.min(0.98, s * dFactor * softness * cProt * 1.18);
      if (alpha <= 0.02) continue;
      const liftRatio = Math.min(255, localBg + 4) / Math.max(30, lum);
      out[p] = clampByte(r * (1 - alpha) + Math.min(255, r * liftRatio) * alpha);
      out[p + 1] = clampByte(g * (1 - alpha) + Math.min(255, g * liftRatio) * alpha);
      out[p + 2] = clampByte(b * (1 - alpha) + Math.min(255, b * liftRatio) * alpha);
    }
  }
  return out;
}

self.onmessage = function(e) {
  if (e.data && e.data.op === 'warp') {
    runWarpJob(e.data);
    return;
  }

  const { jobId, buffer, width, height, filter, adjustments } = e.data;
  let data = new Uint8ClampedArray(buffer);
  if (adjustments && Math.abs(adjustments.deskewAngle || 0) >= 0.05) {
    data = applyFineDeskewRotation(data, width, height, adjustments.deskewAngle);
  }
  if (adjustments && (adjustments.fingerRemoval || 0) > 2) {
    data = applyFingerEdgeRemovalW(data, width, height, adjustments.fingerRemoval);
  }
  if (adjustments && (adjustments.moireRemoval || 0) > 2) {
    data = applyMoireRemovalW(data, width, height, adjustments.moireRemoval);
  }
  if (adjustments && (adjustments.glareReduction || 0) > 2) {
    data = applySpecularGlareReduction(data, width, height, adjustments.glareReduction);
  }
  if (adjustments && (adjustments.creaseFlattening || 0) > 2) {
    data = applyFoldCreaseFlatteningW(data, width, height, adjustments.creaseFlattening);
  }
  if (adjustments && (adjustments.bleedThroughSuppression || 0) > 2) {
    data = applyBleedThroughSuppressionW(data, width, height, adjustments.bleedThroughSuppression);
  }
  const out = new Uint8ClampedArray(data);

  const needsIntegral =
    filter === 'document' ||
    filter === 'bw' ||
    filter === 'magic_color' ||
    filter === 'clean_background' ||
    filter === 'auto_enhance' ||
    filter === 'whiteboard' ||
    filter === 'chalkboard' ||
    filter === 'thermal_receipt' ||
    filter === 'stamp_signature';

  const needsMorphMax =
    filter === 'whiteboard' || filter === 'thermal_receipt' || filter === 'stamp_signature';

  let integral = null;
  let morphMax = null;
  if (needsIntegral) {
    const gray = imageDataToGrayscale(data, width, height);
    integral = buildIntegralImage(gray, width, height);
    if (needsMorphMax) {
      const rMorph = Math.max(5, Math.min(16, Math.round(Math.min(width, height) * 0.025)));
      morphMax = computeMorphologicalMaxEnvelope(gray, width, height, rMorph);
    }
  }

  const radius = Math.max(12, Math.min(48, Math.round(Math.min(width, height) * 0.04)));

  if (filter !== 'original') {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4;
        let r = data[idx];
        let g = data[idx + 1];
        let b = data[idx + 2];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;

        switch (filter) {
          case 'auto_enhance': {
            const localMean = getBoxMean(integral, width, height, x, y, radius);
            const gain = localMean > 40 ? Math.min(1.55, 242 / Math.max(80, localMean)) : 1.05;
            r = clampByte((r * gain - 128) * 1.15 + 132);
            g = clampByte((g * gain - 128) * 1.15 + 132);
            b = clampByte((b * gain - 128) * 1.15 + 132);
            break;
          }
          case 'document': {
            const bg = Math.max(60, getBoxMean(integral, width, height, x, y, radius));
            const ratio = lum / bg;
            let v;
            if (ratio > 0.94) v = 255;
            else if (ratio < 0.62) v = Math.max(14, ratio * 95);
            else {
              const t = (ratio - 0.62) / (0.94 - 0.62);
              v = 20 + t * t * (3 - 2 * t) * 235;
            }
            const c = clampByte(v);
            r = c; g = c; b = c;
            break;
          }
          case 'bw': {
            const localMean = getBoxMean(integral, width, height, x, y, Math.max(8, Math.round(radius * 0.6)));
            const bias = (adjustments.threshold - 145) * 0.35;
            const cutoff = localMean * 0.89 + bias;
            const v = lum < cutoff ? 12 : 255;
            r = v; g = v; b = v;
            break;
          }
          case 'grayscale': {
            const stretched = clampByte((lum - 128) * 1.18 + 132);
            r = stretched; g = stretched; b = stretched;
            break;
          }
          case 'color': {
            const avg = (r + g + b) / 3;
            const sat = 1.28;
            r = clampByte((avg + (r - avg) * sat - 124) * 1.12 + 132);
            g = clampByte((avg + (g - avg) * sat - 124) * 1.12 + 132);
            b = clampByte((avg + (b - avg) * sat - 124) * 1.12 + 132);
            break;
          }
          case 'magic_color': {
            const bg = Math.max(70, getBoxMean(integral, width, height, x, y, radius));
            const scale = Math.min(1.65, 250 / bg);
            const nr = r * scale;
            const ng = g * scale;
            const nb = b * scale;
            const nLum = 0.299 * nr + 0.587 * ng + 0.114 * nb;
            const chroma = Math.max(nr, ng, nb) - Math.min(nr, ng, nb);
            if (nLum > 224 && chroma < 26) {
              r = 255; g = 255; b = 255;
            } else {
              const avg = (nr + ng + nb) / 3;
              r = clampByte((avg + (nr - avg) * 1.38 - 128) * 1.18 + 128);
              g = clampByte((avg + (ng - avg) * 1.38 - 128) * 1.18 + 128);
              b = clampByte((avg + (nb - avg) * 1.38 - 128) * 1.18 + 128);
            }
            break;
          }
          case 'photo': {
            r = clampByte((r - 128) * 1.06 + 130);
            g = clampByte((g - 128) * 1.06 + 130);
            b = clampByte((b - 128) * 1.06 + 130);
            break;
          }
          case 'high_contrast': {
            const factor = 1.55;
            r = clampByte((r - 128) * factor + 132);
            g = clampByte((g - 128) * factor + 132);
            b = clampByte((b - 128) * factor + 132);
            break;
          }
          case 'natural': {
            r = clampByte((r - 128) * 1.08 + 133);
            g = clampByte((g - 128) * 1.08 + 131);
            b = clampByte((b - 128) * 1.05 + 127);
            break;
          }
          case 'clean_background': {
            const bg = Math.max(65, getBoxMean(integral, width, height, x, y, radius));
            const ratio = lum / bg;
            const chroma = Math.max(r, g, b) - Math.min(r, g, b);
            if (ratio > 0.91 && chroma < 32) {
              r = 255; g = 255; b = 255;
            } else {
              const lift = Math.min(1.5, 248 / bg);
              r = clampByte((r * lift - 128) * 1.2 + 128);
              g = clampByte((g * lift - 128) * 1.2 + 128);
              b = clampByte((b * lift - 128) * 1.2 + 128);
            }
            break;
          }
          case 'whiteboard': {
            const boxBg = getBoxMean(integral, width, height, x, y, radius);
            const envBg = morphMax ? morphMax[y * width + x] : boxBg;
            const bg = Math.max(85, envBg * 0.65 + boxBg * 0.35);
            const ratio = lum / bg;
            const chroma = Math.max(r, g, b) - Math.min(r, g, b);
            if (ratio > 0.89 && chroma < 22) {
              r = 255; g = 255; b = 255;
            } else {
              const gain = Math.min(1.75, 248 / bg);
              const nr = r * gain, ng = g * gain, nb = b * gain;
              const avg = (nr + ng + nb) / 3;
              const satBoost = chroma >= 16 ? 1.85 : 1.15;
              const darken = chroma >= 16 ? 0.86 : ratio < 0.78 ? 0.72 : 0.92;
              r = clampByte((avg + (nr - avg) * satBoost) * darken);
              g = clampByte((avg + (ng - avg) * satBoost) * darken);
              b = clampByte((avg + (nb - avg) * satBoost) * darken);
            }
            break;
          }
          case 'chalkboard': {
            const localBg = Math.max(20, getBoxMean(integral, width, height, x, y, radius));
            const diff = lum - localBg;
            const chroma = Math.max(r, g, b) - Math.min(r, g, b);
            if (diff <= 14 && lum < 128) {
              const t = Math.max(0, Math.min(1, lum / 128));
              r = clampByte(18 + t * 14); g = clampByte(25 + t * 16); b = clampByte(23 + t * 15);
            } else {
              const boost = Math.min(2.15, 1.25 + Math.max(0, diff) / 70);
              const nr = Math.min(255, (r - localBg * 0.55) * boost + 45);
              const ng = Math.min(255, (g - localBg * 0.55) * boost + 45);
              const nb = Math.min(255, (b - localBg * 0.55) * boost + 45);
              const avg = (nr + ng + nb) / 3;
              const sat = chroma > 18 ? 1.4 : 1.0;
              r = clampByte(avg + (nr - avg) * sat);
              g = clampByte(avg + (ng - avg) * sat);
              b = clampByte(avg + (nb - avg) * sat);
            }
            break;
          }
          case 'thermal_receipt': {
            const boxBg = getBoxMean(integral, width, height, x, y, Math.max(8, Math.round(radius * 0.7)));
            const envBg = morphMax ? morphMax[y * width + x] : boxBg;
            const bg = Math.max(90, envBg * 0.55 + boxBg * 0.45);
            const drop = bg - lum;
            const noiseFloor = 5.5 + 0.03 * Math.max(0, 255 - bg);
            if (drop <= noiseFloor) {
              r = 255; g = 255; b = 255;
            } else {
              const normInk = Math.min(1, (drop - noiseFloor) / Math.max(24, bg * 0.28));
              const c = clampByte(255 - Math.pow(normInk, 0.44) * 242);
              r = c; g = c; b = c;
            }
            break;
          }
          case 'stamp_signature': {
            const boxBg = getBoxMean(integral, width, height, x, y, radius);
            const envBg = morphMax ? morphMax[y * width + x] : boxBg;
            const bg = Math.max(80, envBg * 0.65 + boxBg * 0.35);
            const ratio = lum / bg;
            const chroma = Math.max(r, g, b) - Math.min(r, g, b);
            const isWarmPaperTint = r >= g && g >= b && (r - b) < 52 && ratio > 0.86;
            const isBlueSig = b > r + 14 && b > g + 4;
            const isRedStamp = r > g + 20 && r > b + 20;
            const isColoredStamp = isBlueSig || isRedStamp || (chroma >= 26 && !isWarmPaperTint);
            if (isColoredStamp) {
              const gain = Math.min(1.65, 252 / bg);
              const nr = r * gain, ng = g * gain, nb = b * gain;
              const avg = (nr + ng + nb) / 3;
              r = clampByte((avg + (nr - avg) * 1.55) * 0.92);
              g = clampByte((avg + (ng - avg) * 1.55) * 0.92);
              b = clampByte((avg + (nb - avg) * 1.55) * 0.92);
            } else if (ratio > 0.89 || isWarmPaperTint) {
              r = 255; g = 255; b = 255;
            } else {
              const t = Math.max(0, Math.min(1, (ratio - 0.56) / (0.89 - 0.56)));
              const c = clampByte(14 + t * t * (3 - 2 * t) * 241);
              r = c; g = c; b = c;
            }
            break;
          }
        }
        out[idx] = r;
        out[idx + 1] = g;
        out[idx + 2] = b;
      }
    }
  }

  const hasManual = adjustments.brightness !== 0 || adjustments.contrast !== 0 || adjustments.saturation !== 0;
  if (hasManual) {
    const bOffset = adjustments.brightness * 1.4;
    const cFactor = (259 * (adjustments.contrast * 1.6 + 255)) / (255 * (259 - adjustments.contrast * 1.6));
    const sFactor = 1 + adjustments.saturation / 100;
    for (let i = 0; i < out.length; i += 4) {
      let r = out[i], g = out[i + 1], b = out[i + 2];
      if (adjustments.saturation !== 0) {
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        r = lum + (r - lum) * sFactor;
        g = lum + (g - lum) * sFactor;
        b = lum + (b - lum) * sFactor;
      }
      if (adjustments.contrast !== 0) {
        r = cFactor * (r - 128) + 128;
        g = cFactor * (g - 128) + 128;
        b = cFactor * (b - 128) + 128;
      }
      if (adjustments.brightness !== 0) {
        r += bOffset; g += bOffset; b += bOffset;
      }
      out[i] = clampByte(r);
      out[i + 1] = clampByte(g);
      out[i + 2] = clampByte(b);
    }
  }

  const sharpAmount = filter === 'original' ? (adjustments.sharpness - 15) / 100 : adjustments.sharpness / 95;
  if (sharpAmount > 0.04 && width > 3 && height > 3) {
    const srcCopy = new Uint8ClampedArray(out);
    const amount = Math.min(1.4, sharpAmount);
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const idx = (y * width + x) * 4;
        const up = idx - width * 4;
        const dn = idx + width * 4;
        const lt = idx - 4;
        const rt = idx + 4;
        for (let c = 0; c < 3; c++) {
          const center = srcCopy[idx + c];
          const blur = (srcCopy[up + c] + srcCopy[dn + c] + srcCopy[lt + c] + srcCopy[rt + c] + center * 4) / 8;
          out[idx + c] = clampByte(center + (center - blur) * amount * 1.8);
        }
      }
    }
  }

  // 3-Stage Extreme De-Blur & Razor-Sharp Ink Restoration Pass
  const deblurStrength = typeof adjustments.deblurStrength === 'number' ? adjustments.deblurStrength : 25;
  const illumStrength = typeof adjustments.illuminationStrength === 'number' ? adjustments.illuminationStrength : deblurStrength;
  const deconvStrength = typeof adjustments.deconvolutionStrength === 'number' ? adjustments.deconvolutionStrength : deblurStrength;
  const shockStrength = typeof adjustments.shockFilterStrength === 'number' ? adjustments.shockFilterStrength : deblurStrength;
  const maxStageStrength = Math.max(deblurStrength, illumStrength, deconvStrength, shockStrength);
  const shouldDeblur =
    filter === 'original'
      ? maxStageStrength > 25 ||
        typeof adjustments.illuminationStrength === 'number' ||
        typeof adjustments.deconvolutionStrength === 'number' ||
        typeof adjustments.shockFilterStrength === 'number'
      : maxStageStrength > 5;

  if (shouldDeblur && width > 5 && height > 5) {
    // Stage 1: Multi-Scale Morphological Envelope + Integral Illumination Division
    if (illumStrength > 20) {
      const s1 = Math.max(0, Math.min(100, illumStrength)) / 100;
      const g2 = imageDataToGrayscale(out, width, height);
      const int2 = buildIntegralImage(g2, width, height);
      const stage1Weight = s1 <= 0.3 ? s1 * 0.45 : Math.min(0.94, 0.135 + (s1 - 0.3) * 1.15);
      const rIllum = Math.min(17, Math.max(4, Math.floor(Math.min(width, height) * 0.15)));
      const rMorph = Math.max(3, Math.min(13, Math.round(rIllum * 0.65)));
      const morphBg = computeMorphologicalMaxEnvelope(g2, width, height, rMorph);
      for (let y = 0; y < height; y++) {
        const row = y * width;
        for (let x = 0; x < width; x++) {
          const idx = (row + x) * 4;
          const boxBg = getBoxMean(int2, width, height, x, y, rIllum);
          const localBg = Math.max(58, morphBg[row + x] * 0.72 + boxBg * 0.28);
          const normGain = 1 + (Math.max(1, Math.min(2.65, 248 / localBg)) - 1) * stage1Weight;
          out[idx] = clampByte(out[idx] * normGain);
          out[idx + 1] = clampByte(out[idx + 1] * normGain);
          out[idx + 2] = clampByte(out[idx + 2] * normGain);
        }
      }
    }

    // Stage 2: Dual-Scale Deconvolution with Noise-Floor Gate (tau = 7)
    const rowStride = width * 4;
    if (deconvStrength > 2) {
      const s2 = Math.max(0, Math.min(100, deconvStrength)) / 100;
      const stage2Src = new Uint8ClampedArray(out);
      const alpha1 = 1.85 * s2;
      const alpha2 = 1.15 * s2;
      const tauNoise = 7;
      for (let y = 2; y < height - 2; y++) {
        for (let x = 2; x < width - 2; x++) {
          const idx = (y * width + x) * 4;
          const up1 = idx - rowStride, dn1 = idx + rowStride, lt1 = idx - 4, rt1 = idx + 4;
          const up2 = idx - rowStride * 2, dn2 = idx + rowStride * 2, lt2 = idx - 8, rt2 = idx + 8;
          const ul1 = up1 - 4, ur1 = up1 + 4, dl1 = dn1 - 4, dr1 = dn1 + 4;
          for (let c = 0; c < 3; c++) {
            const center = stage2Src[idx + c];
            const blurFine = (stage2Src[up1 + c] + stage2Src[dn1 + c] + stage2Src[lt1 + c] + stage2Src[rt1 + c] + center * 4) * 0.125;
            const blurWide = (stage2Src[up2 + c] + stage2Src[dn2 + c] + stage2Src[lt2 + c] + stage2Src[rt2 + c] + stage2Src[ul1 + c] + stage2Src[ur1 + c] + stage2Src[dl1 + c] + stage2Src[dr1 + c]) * 0.125;
            const dFine = center - blurFine;
            const dWide = center - blurWide;
            const absFine = Math.abs(dFine);
            const absWide = Math.abs(dWide);
            const gateFine = absFine <= tauNoise ? Math.max(0, (absFine - 3.5) / tauNoise) : 1;
            const gateWide = absWide <= tauNoise ? Math.max(0, (absWide - 3.5) / tauNoise) : 1;
            out[idx + c] = clampByte(center + dFine * gateFine * alpha1 + dWide * gateWide * alpha2);
          }
        }
      }
    }

    // Stage 3: Morphological Shock-Filter Ink Contraction (kappa = 0.42 * s3, gamma = 1.55)
    if (shockStrength >= 15) {
      const s3 = Math.max(0, Math.min(100, shockStrength)) / 100;
      const stage3Src = new Uint8ClampedArray(out);
      const baseKappa = 0.42 * s3;
      for (let y = 1; y < height - 1; y++) {
        for (let x = 1; x < width - 1; x++) {
          const idx = (y * width + x) * 4;
          const up = idx - rowStride, dn = idx + rowStride, lt = idx - 4, rt = idx + 4;
          for (let c = 0; c < 3; c++) {
            const v0 = stage3Src[idx + c];
            const vUp = stage3Src[up + c], vDn = stage3Src[dn + c], vLt = stage3Src[lt + c], vRt = stage3Src[rt + c];
            const minV = Math.min(v0, vUp, vDn, vLt, vRt);
            const maxV = Math.max(v0, vUp, vDn, vLt, vRt);
            const span = maxV - minV;
            if (span > 12) {
              const mid = (maxV + minV) * 0.5;
              const target = v0 < mid ? minV : maxV;
              const edgeFactor = Math.min(1, (span - 12) / 48);
              const shocked = v0 + (target - v0) * baseKappa * edgeFactor;
              const norm = shocked / 255;
              const sCurve = norm < 0.5
                ? 0.5 * Math.pow(2 * norm, 1 + 0.55 * s3 * edgeFactor)
                : 1 - 0.5 * Math.pow(2 * (1 - norm), 1 + 0.55 * s3 * edgeFactor);
              out[idx + c] = clampByte(sCurve * 255);
            }
          }
        }
      }
    }
  }

  self.postMessage({ jobId, buffer: out.buffer, width, height }, [out.buffer]);
};
`;

/**
 * Pure superseding job-cancellation tracker keyed by logical pipeline channel (e.g. 'editor-preview').
 * Ensures rapid slider drags supersede stale in-flight renders without queueing lag.
 */
export class SupersedingJobTracker {
  private readonly latestByKey = new Map<string, number>();
  private readonly cancelledIds = new Set<number>();

  register(jobId: number, jobKey?: string): number | null {
    if (!jobKey) return null;
    const prevId = this.latestByKey.get(jobKey);
    this.latestByKey.set(jobKey, jobId);
    if (prevId !== undefined && prevId !== jobId) {
      this.cancelledIds.add(prevId);
      return prevId;
    }
    return null;
  }

  isCancelled(jobId: number): boolean {
    return this.cancelledIds.has(jobId);
  }

  complete(jobId: number, jobKey?: string): void {
    this.cancelledIds.delete(jobId);
    if (jobKey && this.latestByKey.get(jobKey) === jobId) {
      this.latestByKey.delete(jobKey);
    }
  }

  reset(): void {
    this.latestByKey.clear();
    this.cancelledIds.clear();
  }
}

const WORKER_WATCHDOG_MS = 12000;
const MAX_WORKER_CRASHES = 2;

let sharedWorker: Worker | null = null;
let sharedWorkerBlobUrl: string | null = null;
let workerCrashCount = 0;
let nextJobId = 1;
const jobTracker = new SupersedingJobTracker();

const pendingJobs = new Map<
  number,
  {
    jobKey?: string;
    resolve: (img: ImageData) => void;
    reject: (err: unknown) => void;
    cancel: () => void;
  }
>();

function terminateSharedWorker(countAsCrash: boolean): void {
  if (countAsCrash) {
    workerCrashCount++;
  }
  if (sharedWorker) {
    try {
      sharedWorker.terminate();
    } catch {
      // ignore terminate errors
    }
    sharedWorker = null;
  }
  if (sharedWorkerBlobUrl) {
    try {
      URL.revokeObjectURL(sharedWorkerBlobUrl);
    } catch {
      // ignore revoke errors
    }
    sharedWorkerBlobUrl = null;
  }
  for (const [id, pending] of pendingJobs) {
    jobTracker.complete(id, pending.jobKey);
    pending.reject(new Error('Worker restarted'));
  }
  pendingJobs.clear();
}

function getOrInitWorker(): Worker | null {
  if (
    typeof window === 'undefined' ||
    typeof Worker === 'undefined' ||
    typeof Blob === 'undefined' ||
    workerCrashCount >= MAX_WORKER_CRASHES
  ) {
    return null;
  }
  if (sharedWorker) return sharedWorker;
  try {
    const blob = new Blob([WORKER_SCRIPT], { type: 'application/javascript' });
    const url = URL.createObjectURL(blob);
    sharedWorkerBlobUrl = url;
    const worker = new Worker(url);
    worker.onmessage = (
      e: MessageEvent<{ jobId: number; buffer: ArrayBuffer; width: number; height: number }>
    ) => {
      const { jobId, buffer, width, height } = e.data;
      const pending = pendingJobs.get(jobId);
      if (pending) {
        pendingJobs.delete(jobId);
        const wasCancelled = jobTracker.isCancelled(jobId);
        jobTracker.complete(jobId, pending.jobKey);
        if (!wasCancelled) {
          pending.resolve(new ImageData(new Uint8ClampedArray(buffer), width, height));
        }
      } else {
        jobTracker.complete(jobId);
      }
    };
    worker.onerror = () => {
      terminateSharedWorker(true);
    };
    sharedWorker = worker;
    return sharedWorker;
  } catch {
    return null;
  }
}

/**
 * Pure synchronous fallback for planar/Coons-patch warp + rotation (used in Node unit tests
 * or environments without Web Workers).
 */
export function warpPixelsSync(
  srcImageData: ImageData,
  quad: QuadPoints,
  outW: number,
  outH: number,
  rotation: 0 | 90 | 180 | 270 = 0,
  edgeCurves?: QuadPoints,
  spineStretch = 0,
  spineSide: SpineSide = 'left'
): ImageData {
  const rw = srcImageData.width;
  const rh = srcImageData.height;
  const srcData = srcImageData.data;
  const isCurved = hasCurvedEdges(quad, edgeCurves, spineStretch);
  const DIVS = 16;
  const coonsMeshPx = isCurved
    ? buildCoonsPatchMesh16x16(quad, edgeCurves, DIVS, spineStretch, spineSide).map((row) =>
        row.map((pt) => ({ x: pt.x * (rw - 1), y: pt.y * (rh - 1) }))
      )
    : null;
  const dstQuad: QuadPoints = [
    { x: 0, y: 0 },
    { x: outW - 1, y: 0 },
    { x: outW - 1, y: outH - 1 },
    { x: 0, y: outH - 1 },
  ];
  const srcPxQuad: QuadPoints = [
    { x: quad[0].x * (rw - 1), y: quad[0].y * (rh - 1) },
    { x: quad[1].x * (rw - 1), y: quad[1].y * (rh - 1) },
    { x: quad[2].x * (rw - 1), y: quad[2].y * (rh - 1) },
    { x: quad[3].x * (rw - 1), y: quad[3].y * (rh - 1) },
  ];
  const Hinv = coonsMeshPx ? null : computeHomography(dstQuad, srcPxQuad);
  const warped = new Uint8ClampedArray(outW * outH * 4);
  const invOutW = 1 / Math.max(1, outW - 1);
  const invOutH = 1 / Math.max(1, outH - 1);

  for (let y = 0; y < outH; y++) {
    const v = y * invOutH;
    const vf = v * DIVS;
    const r0 = Math.min(DIVS - 1, Math.floor(vf));
    const tv = vf - r0;
    const tv1 = 1 - tv;

    for (let x = 0; x < outW; x++) {
      let sx: number;
      let sy: number;
      if (coonsMeshPx) {
        const u = x * invOutW;
        const uf = u * DIVS;
        const c0 = Math.min(DIVS - 1, Math.floor(uf));
        const tu = uf - c0;
        const tu1 = 1 - tu;
        const p00 = coonsMeshPx[r0][c0];
        const p10 = coonsMeshPx[r0][c0 + 1];
        const p01 = coonsMeshPx[r0 + 1][c0];
        const p11 = coonsMeshPx[r0 + 1][c0 + 1];
        sx = p00.x * tu1 * tv1 + p10.x * tu * tv1 + p01.x * tu1 * tv + p11.x * tu * tv;
        sy = p00.y * tu1 * tv1 + p10.y * tu * tv1 + p01.y * tu1 * tv + p11.y * tu * tv;
      } else {
        const m = applyHomography(Hinv!, x, y);
        sx = m.x;
        sy = m.y;
      }
      const dstIdx = (y * outW + x) * 4;
      const cx = Math.max(0, Math.min(rw - 1, Math.round(sx)));
      const cy = Math.max(0, Math.min(rh - 1, Math.round(sy)));
      const si = (cy * rw + cx) * 4;
      warped[dstIdx] = srcData[si];
      warped[dstIdx + 1] = srcData[si + 1];
      warped[dstIdx + 2] = srcData[si + 2];
      warped[dstIdx + 3] = 255;
    }
  }

  const mkImg = (buf: Uint8ClampedArray, w: number, h: number) =>
    typeof ImageData !== 'undefined'
      ? new ImageData(new Uint8ClampedArray(buf.buffer as ArrayBuffer), w, h)
      : ({ data: buf, width: w, height: h } as ImageData);

  if (rotation === 0) return mkImg(warped, outW, outH);
  const swap = rotation === 90 || rotation === 270;
  const finalW = swap ? outH : outW;
  const finalH = swap ? outW : outH;
  const rotated = new Uint8ClampedArray(finalW * finalH * 4);
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const dx = rotation === 90 ? outH - 1 - y : rotation === 180 ? outW - 1 - x : y;
      const dy = rotation === 90 ? x : rotation === 180 ? outH - 1 - y : outW - 1 - x;
      const si = (y * outW + x) * 4;
      const di = (dy * finalW + dx) * 4;
      rotated[di] = warped[si];
      rotated[di + 1] = warped[si + 1];
      rotated[di + 2] = warped[si + 2];
      rotated[di + 3] = 255;
    }
  }
  return mkImg(rotated, finalW, finalH);
}

/**
 * Executes bilinear perspective / 16x16 Coons-patch curved mesh warping + rotation inside
 * the dedicated background Web Worker using transferable ArrayBuffers (zero main-thread jank).
 */
export async function warpPerspectiveOffMainThread(
  srcImageData: ImageData,
  quad: QuadPoints,
  outW: number,
  outH: number,
  rotation: 0 | 90 | 180 | 270 = 0,
  edgeCurves?: QuadPoints,
  spineStretch = 0,
  spineSide: SpineSide = 'left',
  jobKey?: string
): Promise<ImageData> {
  const worker = getOrInitWorker();
  if (!worker) {
    return warpPixelsSync(srcImageData, quad, outW, outH, rotation, edgeCurves, spineStretch, spineSide);
  }

  const rw = srcImageData.width;
  const rh = srcImageData.height;
  const isCurved = hasCurvedEdges(quad, edgeCurves, spineStretch);
  const DIVS = 16;

  let coonsMeshFlat: Float32Array | null = null;
  let Hinv: number[] | null = null;

  if (isCurved) {
    const mesh = buildCoonsPatchMesh16x16(quad, edgeCurves, DIVS, spineStretch, spineSide);
    const flat = new Float32Array((DIVS + 1) * (DIVS + 1) * 2);
    let idx = 0;
    for (let r = 0; r <= DIVS; r++) {
      for (let c = 0; c <= DIVS; c++) {
        flat[idx++] = mesh[r][c].x * (rw - 1);
        flat[idx++] = mesh[r][c].y * (rh - 1);
      }
    }
    coonsMeshFlat = flat;
  } else {
    const dstQuad: QuadPoints = [
      { x: 0, y: 0 },
      { x: outW - 1, y: 0 },
      { x: outW - 1, y: outH - 1 },
      { x: 0, y: outH - 1 },
    ];
    const srcPxQuad: QuadPoints = [
      { x: quad[0].x * (rw - 1), y: quad[0].y * (rh - 1) },
      { x: quad[1].x * (rw - 1), y: quad[1].y * (rh - 1) },
      { x: quad[2].x * (rw - 1), y: quad[2].y * (rh - 1) },
      { x: quad[3].x * (rw - 1), y: quad[3].y * (rh - 1) },
    ];
    Hinv = computeHomography(dstQuad, srcPxQuad);
  }

  const jobId = nextJobId++;
  const supersededId = jobTracker.register(jobId, jobKey ? `warp:${jobKey}` : undefined);
  if (supersededId !== null) {
    const stale = pendingJobs.get(supersededId);
    if (stale) {
      pendingJobs.delete(supersededId);
      stale.cancel();
    }
  }
  const srcCopy = new Uint8ClampedArray(srcImageData.data);

  return new Promise<ImageData>((resolve) => {
    const timeout = window.setTimeout(() => {
      if (pendingJobs.has(jobId)) {
        pendingJobs.delete(jobId);
        jobTracker.complete(jobId, jobKey ? `warp:${jobKey}` : undefined);
        terminateSharedWorker(true);
        resolve(
          warpPixelsSync(srcImageData, quad, outW, outH, rotation, edgeCurves, spineStretch, spineSide)
        );
      }
    }, WORKER_WATCHDOG_MS);

    pendingJobs.set(jobId, {
      jobKey: jobKey ? `warp:${jobKey}` : undefined,
      resolve: (res) => {
        window.clearTimeout(timeout);
        resolve(res);
      },
      reject: () => {
        window.clearTimeout(timeout);
        resolve(
          warpPixelsSync(srcImageData, quad, outW, outH, rotation, edgeCurves, spineStretch, spineSide)
        );
      },
      cancel: () => {
        window.clearTimeout(timeout);
        resolve(srcImageData);
      },
    });

    const transferList: Transferable[] = [srcCopy.buffer];
    if (coonsMeshFlat) transferList.push(coonsMeshFlat.buffer);

    worker.postMessage(
      {
        op: 'warp',
        jobId,
        srcBuffer: srcCopy.buffer,
        rw,
        rh,
        outW,
        outH,
        Hinv,
        coonsMeshFlat,
        divs: DIVS,
        rotation,
      },
      transferList
    );
  });
}

/**
 * Executes `applyFilterAndAdjustments` inside a dedicated background Web Worker when available,
 * transferring the pixel ArrayBuffer with zero main-thread freeze. Falls back cleanly to
 * synchronous execution in Node.js unit tests or restricted environments.
 * Passing `jobKey` supersedes any older in-flight render on the same interactive channel.
 */
export async function applyFilterOffMainThread(
  imageData: ImageData,
  filter: FilterPreset,
  adjustments: ImageAdjustments = DEFAULT_ADJUSTMENTS,
  jobKey?: string
): Promise<ImageData> {
  const worker = getOrInitWorker();
  if (!worker) {
    return applyFilterAndAdjustments(imageData, filter, adjustments);
  }
  const jobId = nextJobId++;
  const supersededId = jobTracker.register(jobId, jobKey ? `filter:${jobKey}` : undefined);
  if (supersededId !== null) {
    const stale = pendingJobs.get(supersededId);
    if (stale) {
      pendingJobs.delete(supersededId);
      stale.cancel();
    }
  }
  const copy = new Uint8ClampedArray(imageData.data);
  return new Promise<ImageData>((resolve) => {
    const timeout = window.setTimeout(() => {
      if (pendingJobs.has(jobId)) {
        pendingJobs.delete(jobId);
        jobTracker.complete(jobId, jobKey ? `filter:${jobKey}` : undefined);
        terminateSharedWorker(true);
        resolve(applyFilterAndAdjustments(imageData, filter, adjustments));
      }
    }, WORKER_WATCHDOG_MS);

    pendingJobs.set(jobId, {
      jobKey: jobKey ? `filter:${jobKey}` : undefined,
      resolve: (res) => {
        window.clearTimeout(timeout);
        resolve(res);
      },
      reject: () => {
        window.clearTimeout(timeout);
        resolve(applyFilterAndAdjustments(imageData, filter, adjustments));
      },
      cancel: () => {
        window.clearTimeout(timeout);
        resolve(imageData);
      },
    });

    worker.postMessage(
      {
        op: 'filter',
        jobId,
        buffer: copy.buffer,
        width: imageData.width,
        height: imageData.height,
        filter,
        adjustments,
      },
      [copy.buffer]
    );
  });
}
