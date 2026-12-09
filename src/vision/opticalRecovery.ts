import type { QuadPoints } from '../types/document';

/**
 * Real-World Optical & Paper Recovery Engines.
 * Pure typed-array CV & signal-processing implementations (zero DOM dependencies)
 * so they execute deterministically across Node unit tests, Web Workers, and browser Canvas.
 */

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function buildIntegralFloat64(src: Float32Array | Uint8Array, width: number, height: number): Float64Array {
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

function rectMean(
  integral: Float64Array,
  width: number,
  height: number,
  x: number,
  y: number,
  rx: number,
  ry: number
): number {
  const x1 = Math.max(0, x - rx);
  const y1 = Math.max(0, y - ry);
  const x2 = Math.min(width, x + rx + 1);
  const y2 = Math.min(height, y + ry + 1);
  const stride = width + 1;
  const sum =
    integral[y2 * stride + x2] -
    integral[y1 * stride + x2] -
    integral[y2 * stride + x1] +
    integral[y1 * stride + x1];
  return sum / Math.max(1, (x2 - x1) * (y2 - y1));
}

function computeMorphologicalMaxEnvelope(
  gray: Uint8Array,
  width: number,
  height: number,
  radius: number
): Uint8Array {
  const r = Math.max(2, Math.min(20, radius));
  const horiz = new Uint8Array(width * height);
  const out = new Uint8Array(width * height);
  const dqIdx = new Int32Array(Math.max(width, height));

  for (let y = 0; y < height; y++) {
    const row = y * width;
    let head = 0;
    let tail = 0;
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
    let head = 0;
    let tail = 0;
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

/**
 * 1. Finger & Thumb Edge Removal (`fingerRemoval: 0..100`)
 *
 * Detects fingers/thumbs holding down curled book pages or receipts along the outer
 * page perimeter using YCbCr chrominance skin-tone segmentation anchored strictly
 * via border-connected BFS flood-fill (so interior photos/stamps are NEVER touched),
 * dilates slightly to absorb the thumb's contact shadow rim, and inpaints with
 * feathered local paper-background tone sampled just inward of the finger contour.
 */
export function applyFingerEdgeRemoval(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  strength: number
): Uint8ClampedArray {
  const s = Math.max(0, Math.min(100, strength)) / 100;
  if (s <= 0.02 || width < 16 || height < 16) return rgba;

  const total = width * height;
  // Maximum intrusion depth from any page border (up to 24% of shorter dimension)
  const maxBandX = Math.max(8, Math.round(width * (0.14 + 0.1 * s)));
  const maxBandY = Math.max(8, Math.round(height * (0.14 + 0.1 * s)));

  // Step 0: Estimate interior paper white (central 60%) for von Kries white-balance normalization
  // so fingers photographed under warm tungsten lamps or cool LEDs map reliably into canonical skin YCbCr
  const ix0 = Math.floor(width * 0.2);
  const ix1 = Math.ceil(width * 0.8);
  const iy0 = Math.floor(height * 0.2);
  const iy1 = Math.ceil(height * 0.8);
  const sampleStep = Math.max(1, Math.floor(Math.min(width, height) / 48));
  let wpR = 0;
  let wpG = 0;
  let wpB = 0;
  let wpCount = 0;
  for (let y = iy0; y < iy1; y += sampleStep) {
    const row = y * width;
    for (let x = ix0; x < ix1; x += sampleStep) {
      const p = (row + x) * 4;
      const r = rgba[p];
      const g = rgba[p + 1];
      const b = rgba[p + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      if (lum > 140 && chroma < 58) {
        wpR += r;
        wpG += g;
        wpB += b;
        wpCount++;
      }
    }
  }
  const paperR = wpCount >= 8 ? wpR / wpCount : 240;
  const paperG = wpCount >= 8 ? wpG / wpCount : 240;
  const paperB = wpCount >= 8 ? wpB / wpCount : 240;
  const paperLum = 0.299 * paperR + 0.587 * paperG + 0.114 * paperB;

  const gainR = Math.max(0.72, Math.min(1.48, 240 / Math.max(85, paperR)));
  const gainG = Math.max(0.72, Math.min(1.48, 240 / Math.max(85, paperG)));
  const gainB = Math.max(0.72, Math.min(1.48, 240 / Math.max(85, paperB)));

  // Step 1: Identify candidate skin-tone & solid dark-shadow occlusion pixels inside the outer border band
  const skinCand = new Uint8Array(total);
  const darkCand = new Uint8Array(total);
  const cbLo = 72 - Math.round(6 * s);
  const cbHi = 132 + Math.round(6 * s);
  const crLo = 129 - Math.round(6 * s);
  const crHi = 182 + Math.round(7 * s);

  for (let y = 0; y < height; y++) {
    const inYBand = y < maxBandY || y >= height - maxBandY;
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (!inYBand && x >= maxBandX && x < width - maxBandX) continue;
      const p = (row + x) * 4;
      const r = rgba[p];
      const g = rgba[p + 1];
      const b = rgba[p + 2];
      const rawLum = 0.299 * r + 0.587 * g + 0.114 * b;

      // White-balance normalized RGB
      const nr = Math.min(255, r * gainR);
      const ng = Math.min(255, g * gainG);
      const nb = Math.min(255, b * gainB);
      const nLum = 0.299 * nr + 0.587 * ng + 0.114 * nb;

      // Exclude bright white paper
      if (nLum > 238) continue;

      const cb = 128 - 0.168736 * nr - 0.331264 * ng + 0.5 * nb;
      const cr = 128 + 0.5 * nr - 0.418688 * ng - 0.081312 * nb;
      const nChroma = Math.max(nr, ng, nb) - Math.min(nr, ng, nb);

      // Broad, inclusive skin-tone envelope covering light, olive, brown, and deep melanin complexions
      const isYCbCrSkin = cb >= cbLo && cb <= cbHi && cr >= crLo && cr <= crHi;
      const isWarmLightToMedium =
        nLum >= 58 && nr >= ng - 6 && nr >= nb + 8 && nChroma >= 11 && nr - nb >= 10;
      const isDeepMelaninSkin =
        nLum >= 22 && nLum < 96 && nr >= ng - 3 && nr >= nb + 4 && nChroma >= 6 && cr >= 129 && cb <= 131;

      if (isYCbCrSkin && (isWarmLightToMedium || isDeepMelaninSkin)) {
        skinCand[row + x] = 1;
      } else if (nLum < 120 && paperLum - rawLum > 52 && nChroma < 48) {
        // Potential solid dark finger silhouette / backlit thumb occlusion near border
        darkCand[row + x] = 1;
      }
    }
  }

  // Promote solid border-band dark occlusions (5x5 density >= 16) into skinCand so thin black
  // text strokes are NEVER swept in, while solid dark backlit thumbs/gloves are cleanly removed
  for (let y = 2; y < height - 2; y++) {
    const inYBand = y < maxBandY || y >= height - maxBandY;
    const row = y * width;
    for (let x = 2; x < width - 2; x++) {
      if (!inYBand && x >= maxBandX && x < width - maxBandX) continue;
      if (!darkCand[row + x] || skinCand[row + x]) continue;
      let solidCount = 0;
      for (let dy = -2; dy <= 2; dy++) {
        const rr = (y + dy) * width;
        for (let dx = -2; dx <= 2; dx++) {
          if (darkCand[rr + x + dx] || skinCand[rr + x + dx]) solidCount++;
        }
      }
      if (solidCount >= 17) {
        skinCand[row + x] = 1;
      }
    }
  }

  // Step 2: Border-anchored BFS flood-fill from skin/occlusion seeds touching the outer rim
  const fingerMask = new Uint8Array(total);
  const queue = new Int32Array(total);
  let qHead = 0;
  let qTail = 0;
  const seedMargin = Math.max(2, Math.min(6, Math.round(Math.min(width, height) * 0.015)));

  const enqueueIfSkin = (idx: number) => {
    if (skinCand[idx] && !fingerMask[idx]) {
      fingerMask[idx] = 1;
      queue[qTail++] = idx;
    }
  };

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < seedMargin; x++) {
      enqueueIfSkin(y * width + x);
      enqueueIfSkin(y * width + (width - 1 - x));
    }
  }
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < seedMargin; y++) {
      enqueueIfSkin(y * width + x);
      enqueueIfSkin((height - 1 - y) * width + x);
    }
  }

  while (qHead < qTail) {
    const idx = queue[qHead++];
    const x = idx % width;
    const y = (idx - x) / width;

    if (x > 0 && skinCand[idx - 1] && !fingerMask[idx - 1]) {
      fingerMask[idx - 1] = 1;
      queue[qTail++] = idx - 1;
    }
    if (x + 1 < width && skinCand[idx + 1] && !fingerMask[idx + 1]) {
      fingerMask[idx + 1] = 1;
      queue[qTail++] = idx + 1;
    }
    if (y > 0 && skinCand[idx - width] && !fingerMask[idx - width]) {
      fingerMask[idx - width] = 1;
      queue[qTail++] = idx - width;
    }
    if (y + 1 < height && skinCand[idx + width] && !fingerMask[idx + width]) {
      fingerMask[idx + width] = 1;
      queue[qTail++] = idx + width;
    }
  }

  // Require a meaningful finger cluster (>= 0.12% of page area) to avoid removing tiny warm border specks
  if (qTail < Math.max(24, Math.floor(total * 0.0012))) {
    return rgba;
  }

  // Step 3: Dilate finger mask by 2..4px to cover contact shadow rim & compute soft feather alpha
  const dilateR = Math.max(2, Math.min(5, Math.round(2 + s * 3)));
  const featherR = dilateR + 3;
  // BFS distance transform outward from fingerMask up to featherR
  const distMap = new Uint8Array(total);
  distMap.fill(255);
  qHead = 0;
  qTail = 0;
  for (let i = 0; i < total; i++) {
    if (fingerMask[i]) {
      distMap[i] = 0;
      queue[qTail++] = i;
    }
  }

  // Sample surrounding clean paper ring (pixels at distance dilateR+1 .. featherR+6 that are paper-like)
  const sampleMaxDist = featherR + 6;
  let paperSumR = 0;
  let paperSumG = 0;
  let paperSumB = 0;
  let paperCount = 0;

  while (qHead < qTail) {
    const idx = queue[qHead++];
    const d = distMap[idx];
    if (d >= sampleMaxDist) continue;
    const nd = d + 1;
    const x = idx % width;
    const y = (idx - x) / width;

    const neighbors = [
      x > 0 ? idx - 1 : -1,
      x + 1 < width ? idx + 1 : -1,
      y > 0 ? idx - width : -1,
      y + 1 < height ? idx + width : -1,
    ];
    for (let k = 0; k < 4; k++) {
      const ni = neighbors[k];
      if (ni < 0 || distMap[ni] <= nd) continue;
      distMap[ni] = nd;
      queue[qTail++] = ni;

      if (nd > dilateR + 1 && nd <= sampleMaxDist) {
        const p = ni * 4;
        const r = rgba[p];
        const g = rgba[p + 1];
        const b = rgba[p + 2];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const chroma = Math.max(r, g, b) - Math.min(r, g, b);
        // Clean paper samples (not dark text and not skin)
        if (lum > 155 && chroma < 38) {
          paperSumR += r;
          paperSumG += g;
          paperSumB += b;
          paperCount++;
        }
      }
    }
  }

  // Fallback global bright paper estimate if finger touched dark margin
  if (paperCount < 16) {
    const step = Math.max(1, Math.floor(total / 2000));
    for (let i = 0; i < total; i += step) {
      if (fingerMask[i]) continue;
      const p = i * 4;
      const lum = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
      if (lum > 180) {
        paperSumR += rgba[p];
        paperSumG += rgba[p + 1];
        paperSumB += rgba[p + 2];
        paperCount++;
      }
    }
  }

  const fillR = paperCount > 0 ? paperSumR / paperCount : 248;
  const fillG = paperCount > 0 ? paperSumG / paperCount : 248;
  const fillB = paperCount > 0 ? paperSumB / paperCount : 248;

  const out = new Uint8ClampedArray(rgba);
  for (let i = 0; i < total; i++) {
    const d = distMap[i];
    if (d > featherR) continue;
    const p = i * 4;
    let alpha: number;
    if (d <= dilateR) {
      alpha = Math.min(1, 0.72 + 0.28 * s);
    } else {
      const t = 1 - (d - dilateR) / Math.max(1, featherR - dilateR + 1);
      alpha = t * t * (3 - 2 * t) * Math.min(1, 0.72 + 0.28 * s);
    }
    out[p] = clampByte(rgba[p] * (1 - alpha) + fillR * alpha);
    out[p + 1] = clampByte(rgba[p + 1] * (1 - alpha) + fillG * alpha);
    out[p + 2] = clampByte(rgba[p + 2] * (1 - alpha) + fillB * alpha);
  }
  return out;
}

/**
 * 2. Moiré & Screen-Grid Removal (`moireRemoval: 0..100`)
 *
 * Strips rainbow RGB subpixel interference (chromatic moiré) and periodic pixel-grid
 * ripple when photographing laptop monitors, TVs, or halftone magazines.
 * - Stage A: Converts to YCbCr and applies separable chroma low-pass smoothing weighted
 *   by local chromatic oscillation energy, eliminating rainbow waves while preserving
 *   sharp luminance text strokes and flat genuine highlights.
 * - Stage B: Applies a directional periodic-alternation notch filter on Y that damps
 *   2-4px checkerboard/scanline grids while protecting monotonic step-edges (letters).
 */
export function applyMoireRemoval(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  strength: number
): Uint8ClampedArray {
  const s = Math.max(0, Math.min(100, strength)) / 100;
  if (s <= 0.02 || width < 8 || height < 8) return rgba;

  const total = width * height;
  const Y = new Float32Array(total);
  const Cb = new Float32Array(total);
  const Cr = new Float32Array(total);

  for (let i = 0, p = 0; i < total; i++, p += 4) {
    const r = rgba[p];
    const g = rgba[p + 1];
    const b = rgba[p + 2];
    Y[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    Cb[i] = -0.168736 * r - 0.331264 * g + 0.5 * b;
    Cr[i] = 0.5 * r - 0.418688 * g - 0.081312 * b;
  }

  // Stage A: Integral-image chromatic smoothing on Cb/Cr (kills rainbow screen interference)
  const intCb = buildIntegralFloat64(Cb, width, height);
  const intCr = buildIntegralFloat64(Cr, width, height);
  const chromaR = Math.max(2, Math.min(8, Math.round(2 + s * 6)));
  const outCb = new Float32Array(total);
  const outCr = new Float32Array(total);

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const idx = row + x;
      const meanCb = rectMean(intCb, width, height, x, y, chromaR, chromaR);
      const meanCr = rectMean(intCr, width, height, x, y, chromaR, chromaR);
      const dev = Math.hypot(Cb[idx] - meanCb, Cr[idx] - meanCr);
      // Chromatic moiré exhibits oscillating chroma around neutral; suppress deviation strongly
      // and attenuate residual rainbow cast proportional to strength
      const smoothMix = Math.min(0.95, s * (0.65 + Math.min(0.35, dev / 32)));
      const neutralPull = Math.min(0.7, s * 0.65 * Math.min(1, dev / 18));
      outCb[idx] = (Cb[idx] * (1 - smoothMix) + meanCb * smoothMix) * (1 - neutralPull);
      outCr[idx] = (Cr[idx] * (1 - smoothMix) + meanCr * smoothMix) * (1 - neutralPull);
    }
  }

  // Stage B: Directional periodic luminance grid / halftone suppression (protects real edges)
  const outY = new Float32Array(Y);
  const gridStrength = s * 0.82;
  for (let y = 2; y < height - 2; y++) {
    const row = y * width;
    for (let x = 2; x < width - 2; x++) {
      const idx = row + x;
      const yc = Y[idx];
      const yl = Y[idx - 1];
      const yr = Y[idx + 1];
      const yu = Y[idx - width];
      const yd = Y[idx + width];

      // Check horizontal and vertical oscillation vs monotonic step edge:
      // On a true step edge (e.g. letter stroke), (yc - yl) and (yr - yc) have the SAME sign.
      // On a periodic moiré/screen grid peak or trough, (yc - yl) and (yc - yr) have the SAME sign!
      const hPeak = (yc - yl) * (yc - yr);
      const vPeak = (yc - yu) * (yc - yd);

      let targetY = yc;
      let weight = 0;

      if (hPeak > 4) {
        const avgH = 0.5 * (yl + yr);
        const oscH = Math.abs(yc - avgH);
        // Also inspect 2px neighbor similarity (periodic wave repeats every 2px)
        const period2H = Math.abs(yc - 0.5 * (Y[idx - 2] + Y[idx + 2]));
        if (oscH > 2 && period2H < oscH * 1.15) {
          targetY = avgH;
          weight = Math.min(1, oscH / 28) * gridStrength;
        }
      }
      if (vPeak > 4) {
        const avgV = 0.5 * (yu + yd);
        const oscV = Math.abs(yc - avgV);
        const period2V = Math.abs(yc - 0.5 * (Y[idx - width * 2] + Y[idx + width * 2]));
        if (oscV > 2 && period2V < oscV * 1.15) {
          const wV = Math.min(1, oscV / 28) * gridStrength;
          if (wV > weight) {
            targetY = avgV;
            weight = wV;
          }
        }
      }

      if (weight > 0.01) {
        outY[idx] = yc * (1 - weight) + targetY * weight;
      }
    }
  }

  // Reconstruct RGBA from cleaned YCbCr
  const out = new Uint8ClampedArray(rgba.length);
  for (let i = 0, p = 0; i < total; i++, p += 4) {
    const yv = outY[i];
    const cb = outCb[i];
    const cr = outCr[i];
    out[p] = clampByte(yv + 1.402 * cr);
    out[p + 1] = clampByte(yv - 0.344136 * cb - 0.714136 * cr);
    out[p + 2] = clampByte(yv + 1.772 * cb);
    out[p + 3] = 255;
  }
  return out;
}

/**
 * 3. Double-Sided Bleed-Through Suppression (`bleedThroughSuppression: 0..100`)
 *
 * Removes faint reverse-side ink showing through thin exam sheets, newspapers, or
 * carbon-copy invoices by separating soft, low-optical-density bleed-through strokes
 * from crisp, high-density front-side ink and colored pen/stamp markings.
 */
export function applyBleedThroughSuppression(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  strength: number
): Uint8ClampedArray {
  const s = Math.max(0, Math.min(100, strength)) / 100;
  if (s <= 0.02 || width < 8 || height < 8) return rgba;

  const total = width * height;
  const gray = new Uint8Array(total);
  for (let i = 0, p = 0; i < total; i++, p += 4) {
    gray[i] = Math.round(0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2]);
  }

  const intGray = buildIntegralFloat64(gray, width, height);
  const bgR = Math.max(10, Math.min(34, Math.round(Math.min(width, height) * 0.045)));

  // Compute global page ink floor (2nd percentile of luminance, clamped <= 80) so blank front regions
  // containing ONLY reverse-side bleed-through still measure true optical density relative to real ink.
  const hist = new Int32Array(256);
  for (let i = 0; i < total; i++) hist[gray[i]]++;
  let acc = 0;
  let globalInkFloor = 35;
  const target2 = Math.max(1, Math.floor(total * 0.02));
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= target2) {
      globalInkFloor = Math.min(80, v);
      break;
    }
  }

  // Maximum optical density ceiling for bleed-through classification scales with strength
  const bleedDensityCeiling = 0.24 + 0.24 * s; // 0.24..0.48 relative to global front-ink dynamic range
  const out = new Uint8ClampedArray(rgba);

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const idx = row + x;
      const p = idx * 4;
      const r = rgba[p];
      const g = rgba[p + 1];
      const b = rgba[p + 2];
      const lum = gray[idx];

      // Preserve vivid colored ink (blue pens, red stamps, highlights)
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      if (chroma > 36) continue;

      const localBg = Math.max(120, rectMean(intGray, width, height, x, y, bgR, bgR));
      if (lum >= localBg - 3) continue; // already clean paper

      const dynamicSpan = Math.max(90, localBg - globalInkFloor);
      const relDensity = (localBg - lum) / dynamicSpan;

      // Never suppress deep front-side ink
      if (relDensity >= bleedDensityCeiling + 0.12) continue;

      // Local edge sharpness check: front-side ink has sharp high-contrast edges, bleed-through diffuses softly
      const gx = x > 0 && x + 1 < width ? Math.abs(gray[idx + 1] - gray[idx - 1]) : 0;
      const gy = y > 0 && y + 1 < height ? Math.abs(gray[idx + width] - gray[idx - width]) : 0;
      const grad = 0.5 * (gx + gy);

      const softness = grad > 72 ? Math.max(0.2, 1 - (grad - 72) / 90) : 1;
      const densityFactor =
        relDensity <= bleedDensityCeiling
          ? 1
          : Math.max(0, 1 - (relDensity - bleedDensityCeiling) / 0.12);
      const chromaProtection = Math.max(0, 1 - chroma / 38);

      const suppressAlpha = Math.min(0.98, s * densityFactor * softness * chromaProtection * 1.18);
      if (suppressAlpha <= 0.02) continue;

      // Lift pixel smoothly toward clean local paper luminance while preserving subtle paper tint
      const targetLum = Math.min(255, localBg + 4);
      const liftRatio = targetLum / Math.max(30, lum);
      const targetR = Math.min(255, r * liftRatio);
      const targetG = Math.min(255, g * liftRatio);
      const targetB = Math.min(255, b * liftRatio);

      out[p] = clampByte(r * (1 - suppressAlpha) + targetR * suppressAlpha);
      out[p + 1] = clampByte(g * (1 - suppressAlpha) + targetG * suppressAlpha);
      out[p + 2] = clampByte(b * (1 - suppressAlpha) + targetB * suppressAlpha);
    }
  }
  return out;
}

/**
 * 4. Fold-Crease & Crumple Shadow Flattening (`creaseFlattening: 0..100`)
 *
 * Removes sharp linear fold shadows from pocket-folded receipts and tri-fold mailed letters.
 * Computes anisotropic horizontal-strip and vertical-strip reflectance profiles on the
 * local morphological paper-ceiling envelope (so thin black text strokes are ignored while
 * true paper fold-crease shadow valleys are flattened back to uniform paper luminance).
 */
export function applyFoldCreaseFlattening(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  strength: number
): Uint8ClampedArray {
  const s = Math.max(0, Math.min(100, strength)) / 100;
  if (s <= 0.02 || width < 16 || height < 16) return rgba;

  const total = width * height;
  const gray = new Uint8Array(total);
  for (let i = 0, p = 0; i < total; i++, p += 4) {
    gray[i] = Math.round(0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2]);
  }

  // Morphological max envelope strips out thin dark text glyphs while preserving paper fold shadow bands
  const textErodeR = Math.max(3, Math.min(7, Math.round(Math.min(width, height) * 0.028)));
  const paperEnv = computeMorphologicalMaxEnvelope(gray, width, height, textErodeR);

  // Estimate global paper reflectance (85th percentile of paper envelope)
  const hist = new Int32Array(256);
  for (let i = 0; i < total; i++) hist[paperEnv[i]]++;
  let acc = 0;
  let paperRef = 240;
  const target85 = Math.floor(total * 0.85);
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= target85) {
      paperRef = Math.max(175, Math.min(252, v));
      break;
    }
  }

  const intEnv = buildIntegralFloat64(paperEnv, width, height);
  const longR = Math.max(12, Math.min(44, Math.round(Math.min(width, height) * 0.09)));

  const out = new Uint8ClampedArray(rgba);

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const idx = row + x;
      const p = idx * 4;
      const lum = gray[idx];

      // 1D horizontal & vertical paper-envelope strips isolate linear fold valleys without bleeding across edges
      const hStripBg = rectMean(intEnv, width, height, x, y, longR, 0);
      const vStripBg = rectMean(intEnv, width, height, x, y, 0, longR);
      const wideBg = rectMean(intEnv, width, height, x, y, longR, longR);

      const refTop = Math.max(wideBg, paperRef);
      const hDip = Math.max(0, refTop - hStripBg);
      const vDip = Math.max(0, refTop - vStripBg);
      const maxDip = Math.max(hDip, vDip);
      if (maxDip < 4) continue;

      const creaseBg = hDip >= vDip ? hStripBg : vStripBg;
      const rawGain = Math.min(2.15, paperRef / Math.max(70, creaseBg));
      const dipConfidence = Math.min(1, (maxDip - 3) / 16);

      // Protect dark text strokes from being brightened while lifting shadowed paper inside the crease
      const inkRatio = lum / Math.max(40, creaseBg);
      const inkWeight = inkRatio < 0.55 ? 0.08 : inkRatio < 0.82 ? 0.55 : 1.0;

      const gain = 1 + (rawGain - 1) * s * dipConfidence * inkWeight;
      out[p] = clampByte(rgba[p] * gain);
      out[p + 1] = clampByte(rgba[p + 1] * gain);
      out[p + 2] = clampByte(rgba[p + 2] * gain);
    }
  }

  return out;
}

export interface AutoOrientationResult {
  /** Clockwise rotation delta (0, 90, 180, or 270 degrees) needed to make the page upright */
  rotationDelta: 0 | 90 | 180 | 270;
  confidence: number; // 0..1
  reason: string;
}

/**
 * 5. Auto-Orientation Correction (0° / 90° / 180° / 270°)
 *
 * Uses pure text-line projection-profile anisotropy (to separate upright/upside-down
 * from sideways 90°/270° scans) combined with LTR left-vs-right line margin variance
 * and header/top-half structural mass (to distinguish 0° vs 180° and 90° vs 270°).
 */
export function detectAutoOrientation(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): AutoOrientationResult {
  if (width < 32 || height < 32) {
    return { rotationDelta: 0, confidence: 0, reason: 'Image too small for orientation analysis' };
  }

  // Downsample to <= 240px on the longest edge for fast (<12ms) analysis
  const scale = Math.min(1, 240 / Math.max(width, height));
  const sw = Math.max(32, Math.round(width * scale));
  const sh = Math.max(32, Math.round(height * scale));
  const gray = new Uint8Array(sw * sh);
  let sumLum = 0;

  for (let y = 0; y < sh; y++) {
    const sy = Math.min(height - 1, Math.floor(y / scale));
    for (let x = 0; x < sw; x++) {
      const sx = Math.min(width - 1, Math.floor(x / scale));
      const p = (sy * width + sx) * 4;
      const lum = Math.round(0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2]);
      gray[y * sw + x] = lum;
      sumLum += lum;
    }
  }

  const meanLum = sumLum / (sw * sh);
  const inkCutoff = Math.min(200, meanLum - 26);

  // Build binary ink mask ignoring outer 5% border
  const mx = Math.max(2, Math.floor(sw * 0.05));
  const my = Math.max(2, Math.floor(sh * 0.05));
  const ink = new Uint8Array(sw * sh);
  let totalInk = 0;
  for (let y = my; y < sh - my; y++) {
    const row = y * sw;
    for (let x = mx; x < sw - mx; x++) {
      if (gray[row + x] < inkCutoff) {
        ink[row + x] = 1;
        totalInk++;
      }
    }
  }

  if (totalInk < 30) {
    return { rotationDelta: 0, confidence: 0, reason: 'Insufficient text strokes detected' };
  }

  // Projection profiles: rowProj[y] counts ink along horizontal lines; colProj[x] along vertical columns
  const rowProj = new Int32Array(sh);
  const colProj = new Int32Array(sw);
  for (let y = my; y < sh - my; y++) {
    const row = y * sw;
    for (let x = mx; x < sw - mx; x++) {
      if (ink[row + x]) {
        rowProj[y]++;
        colProj[x]++;
      }
    }
  }

  // Normalize derivative energy by dimension so portrait/landscape aspect ratios stay unbiased
  let horizLineEnergy = 0;
  for (let y = my + 1; y < sh - my; y++) {
    const d = (rowProj[y] - rowProj[y - 1]) / sw;
    horizLineEnergy += d * d;
  }
  horizLineEnergy /= Math.max(1, sh - 2 * my);

  let vertLineEnergy = 0;
  for (let x = mx + 1; x < sw - mx; x++) {
    const d = (colProj[x] - colProj[x - 1]) / sh;
    vertLineEnergy += d * d;
  }
  vertLineEnergy /= Math.max(1, sw - 2 * mx);

  const isSideways = vertLineEnergy > horizLineEnergy * 1.22;

  // Helper to measure margin alignment variance on an array of line spans [start, end]
  const calcVariance = (vals: number[]): number => {
    if (vals.length < 2) return 0;
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    let v = 0;
    for (const x of vals) v += (x - mean) * (x - mean);
    return v / vals.length;
  };

  if (!isSideways) {
    // Text lines are horizontal -> distinguish 0° (upright) vs 180° (upside-down)
    // Extract horizontal text bands and compare left-margin neatness vs right-margin neatness
    const rowThresh = Math.max(2, Math.floor((sw - 2 * mx) * 0.025));
    const leftStarts: number[] = [];
    const rightEnds: number[] = [];
    let topHalfInk = 0;
    let botHalfInk = 0;
    const midY = sh >> 1;

    let inBand = false;
    let bandStart = 0;
    for (let y = my; y <= sh - my; y++) {
      const active = y < sh - my && rowProj[y] >= rowThresh;
      if (active && !inBand) {
        inBand = true;
        bandStart = y;
      } else if (!active && inBand) {
        inBand = false;
        const bandEnd = y - 1;
        if (bandEnd - bandStart >= 1) {
          let minX = sw;
          let maxX = -1;
          for (let by = bandStart; by <= bandEnd; by++) {
            const r = by * sw;
            for (let x = mx; x < sw - mx; x++) {
              if (ink[r + x]) {
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (by < midY) topHalfInk++;
                else botHalfInk++;
              }
            }
          }
          if (maxX > minX + 4) {
            leftStarts.push(minX / sw);
            rightEnds.push((sw - 1 - maxX) / sw);
          }
        }
      }
    }

    const varLeft = calcVariance(leftStarts);
    const varRight = calcVariance(rightEnds);
    // On an upright LTR page, leftStarts are tightly aligned (low varLeft) and rightEnds are ragged (high varRight).
    // On an upside-down 180° page, rightEnds are tightly aligned (low varRight) and leftStarts are ragged!
    const marginScore180 = varLeft - varRight; // > 0 indicates upside-down
    const topBias180 = (botHalfInk - topHalfInk) / Math.max(1, topHalfInk + botHalfInk);

    const upsideDownVote =
      (leftStarts.length >= 3 && varLeft > varRight * 1.65 && varLeft > 0.0018) ||
      (marginScore180 > 0.0025 && topBias180 > 0.05);

    if (upsideDownVote) {
      const conf = Math.max(0.55, Math.min(0.95, 0.58 + marginScore180 * 45));
      return {
        rotationDelta: 180,
        confidence: conf,
        reason: 'Detected upside-down text alignment (180°)',
      };
    }

    const axisRatio = horizLineEnergy / Math.max(1e-9, vertLineEnergy);
    return {
      rotationDelta: 0,
      confidence: Math.min(0.96, 0.55 + Math.min(0.4, (axisRatio - 1) * 0.25)),
      reason: 'Document text lines are already upright (0°)',
    };
  }

  // Sideways (text lines run vertically) -> distinguish 90° CW vs 270° CW
  // If a page was rotated 90° CCW (needs +90° CW to fix):
  //   original top -> left side (small X); original left-margin -> bottom (large Y)
  // If a page was rotated 90° CW (needs +270° CW to fix):
  //   original top -> right side (large X); original left-margin -> top (small Y)
  const colThresh = Math.max(2, Math.floor((sh - 2 * my) * 0.025));
  const topStarts: number[] = [];
  const botEnds: number[] = [];
  let leftHalfInk = 0;
  let rightHalfInk = 0;
  const midX = sw >> 1;

  let inBand = false;
  let bandStart = 0;
  for (let x = mx; x <= sw - mx; x++) {
    const active = x < sw - mx && colProj[x] >= colThresh;
    if (active && !inBand) {
      inBand = true;
      bandStart = x;
    } else if (!active && inBand) {
      inBand = false;
      const bandEnd = x - 1;
      if (bandEnd - bandStart >= 1) {
        let minY = sh;
        let maxY = -1;
        for (let bx = bandStart; bx <= bandEnd; bx++) {
          for (let y = my; y < sh - my; y++) {
            if (ink[y * sw + bx]) {
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
              if (bx < midX) leftHalfInk++;
              else rightHalfInk++;
            }
          }
        }
        if (maxY > minY + 4) {
          topStarts.push(minY / sh);
          botEnds.push((sh - 1 - maxY) / sh);
        }
      }
    }
  }

  const varTop = calcVariance(topStarts);
  const varBot = calcVariance(botEnds);
  const axisConfidence = Math.min(0.95, 0.6 + Math.min(0.35, (vertLineEnergy / Math.max(1e-9, horizLineEnergy) - 1.2) * 0.2));

  // If botEnds have tighter alignment than topStarts (or left half carries header mass), rotating +90° CW restores upright!
  const vote90 =
    (topStarts.length >= 3 && varBot < varTop * 0.72) ||
    (Math.abs(varBot - varTop) < 0.0012 && leftHalfInk >= rightHalfInk);

  if (vote90) {
    return {
      rotationDelta: 90,
      confidence: axisConfidence,
      reason: 'Sideways text lines detected — rotate 90° clockwise',
    };
  }
  return {
    rotationDelta: 270,
    confidence: axisConfidence,
    reason: 'Sideways text lines detected — rotate 90° counter-clockwise (270°)',
  };
}

export interface LiveOpticalMeterMetrics {
  focusScore: number; // 0..100 (Laplacian + Tenengrad focus score inside document quad)
  focusLabel: 'Razor Sharp' | 'Sharp' | 'Soft Focus' | 'Out of Focus';
  exposureScore: number; // 0..100
  exposureEv: number; // -2.0 to +2.0 EV relative to ideal document paper luminance (~188)
  exposureLabel: 'Balanced' | 'Underexposed' | 'Slightly Dark' | 'Overexposed';
  glareRatio: number; // 0..1
  clippedHighlightRatio: number; // 0..1
  crushedShadowRatio: number; // 0..1
  overallReady: boolean;
  warningMessage: string | null;
}

/**
 * 6. Live Focus & Exposure Quality Meter (for real-time Camera Viewfinder HUD)
 *
 * Evaluates focus sharpness (combined Laplacian + Tenengrad energy) and photometric
 * exposure (EV deviation, clipped highlights, crushed shadows) strictly inside the
 * detected document bounding region so desk texture never skews the meter.
 */
export function computeLiveOpticalMeter(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  quad?: QuadPoints
): LiveOpticalMeterMetrics {
  if (width < 12 || height < 12) {
    return {
      focusScore: 0,
      focusLabel: 'Out of Focus',
      exposureScore: 0,
      exposureEv: 0,
      exposureLabel: 'Underexposed',
      glareRatio: 0,
      clippedHighlightRatio: 0,
      crushedShadowRatio: 0,
      overallReady: false,
      warningMessage: 'Waiting for camera frame',
    };
  }

  // Compute ROI inside detected document quad (or central 80% if no quad supplied)
  let minX = Math.floor(width * 0.1);
  let maxX = Math.ceil(width * 0.9);
  let minY = Math.floor(height * 0.1);
  let maxY = Math.ceil(height * 0.9);
  if (quad) {
    const xs = quad.map((p) => p.x);
    const ys = quad.map((p) => p.y);
    minX = Math.max(1, Math.floor(Math.min(...xs) * width));
    maxX = Math.min(width - 2, Math.ceil(Math.max(...xs) * width));
    minY = Math.max(1, Math.floor(Math.min(...ys) * height));
    maxY = Math.min(height - 2, Math.ceil(Math.max(...ys) * height));
    if (maxX - minX < 10 || maxY - minY < 10) {
      minX = 1;
      maxX = width - 2;
      minY = 1;
      maxY = height - 2;
    }
  }

  const gray = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    gray[i] = Math.round(0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2]);
  }

  let lumSum = 0;
  let clippedCount = 0;
  let crushedCount = 0;
  let glareCount = 0;
  let lapEnergy = 0;
  let tenengradEnergy = 0;
  let count = 0;

  for (let y = Math.max(1, minY); y <= Math.min(height - 2, maxY); y++) {
    const row = y * width;
    for (let x = Math.max(1, minX); x <= Math.min(width - 2, maxX); x++) {
      const idx = row + x;
      const c = gray[idx];
      lumSum += c;
      if (c >= 248) clippedCount++;
      if (c <= 28) crushedCount++;

      const p = idx * 4;
      const chroma = Math.max(rgba[p], rgba[p + 1], rgba[p + 2]) - Math.min(rgba[p], rgba[p + 1], rgba[p + 2]);
      if (c >= 242 && chroma < 14) glareCount++;

      const lap = 4 * c - gray[idx - 1] - gray[idx + 1] - gray[idx - width] - gray[idx + width];
      lapEnergy += lap * lap;

      const gx = gray[idx + 1] - gray[idx - 1];
      const gy = gray[idx + width] - gray[idx - width];
      tenengradEnergy += gx * gx + gy * gy;
      count++;
    }
  }

  const n = Math.max(1, count);
  const meanLum = lumSum / n;
  const clippedHighlightRatio = clippedCount / n;
  const crushedShadowRatio = crushedCount / n;
  const glareRatio = glareCount / n;

  // Combined Laplacian + Tenengrad focus metric calibrated to 0..100
  const lapRms = Math.sqrt(lapEnergy / n);
  const tenRms = Math.sqrt(tenengradEnergy / n);
  const combinedEdge = lapRms * 0.6 + tenRms * 0.4;
  const focusScore = Math.max(0, Math.min(100, Math.round((combinedEdge / 38) * 100)));

  const focusLabel: LiveOpticalMeterMetrics['focusLabel'] =
    focusScore >= 72
      ? 'Razor Sharp'
      : focusScore >= 48
        ? 'Sharp'
        : focusScore >= 28
          ? 'Soft Focus'
          : 'Out of Focus';

  // Exposure EV relative to ideal document luminance (~182)
  const rawEv = Math.log2(Math.max(18, meanLum) / 182);
  const exposureEv = Math.max(-2.0, Math.min(2.0, Math.round(rawEv * 10) / 10));

  let exposureScore = Math.round(100 - Math.abs(exposureEv) * 42 - clippedHighlightRatio * 75 - crushedShadowRatio * 55);
  exposureScore = Math.max(0, Math.min(100, exposureScore));

  const exposureLabel: LiveOpticalMeterMetrics['exposureLabel'] =
    exposureEv <= -0.8 || meanLum < 92
      ? 'Underexposed'
      : exposureEv <= -0.4
        ? 'Slightly Dark'
        : exposureEv >= 0.45 || clippedHighlightRatio > 0.38
          ? 'Overexposed'
          : 'Balanced';

  let warningMessage: string | null = null;
  if (focusScore < 34) {
    warningMessage = 'Hold steady — image looks blurry';
  } else if (exposureLabel === 'Underexposed') {
    warningMessage = 'Low light — turn on Flash or move to brighter light';
  } else if (clippedHighlightRatio > 0.32 && glareRatio > 0.25) {
    warningMessage = 'Strong glare detected — tilt phone slightly';
  }

  return {
    focusScore,
    focusLabel,
    exposureScore,
    exposureEv,
    exposureLabel,
    glareRatio,
    clippedHighlightRatio,
    crushedShadowRatio,
    overallReady: focusScore >= 40 && exposureLabel !== 'Underexposed' && warningMessage === null,
    warningMessage,
  };
}
