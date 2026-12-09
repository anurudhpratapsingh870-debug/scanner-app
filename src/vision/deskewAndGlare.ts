/**
 * Fine Auto-Deskew (±15° horizontal projection-profile variance maximization)
 * and Specular Glare / Hotspot Suppression for glossy receipts, IDs, and book pages.
 * Pure typed-array vision algorithms with zero DOM dependencies so they run identically
 * in Web Workers, browsers, and Node unit tests.
 */

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
}

/**
 * Estimates the fine corrective rotation angle (in degrees, -15..+15) needed to make
 * tilted text lines perfectly horizontal using coarse-to-fine projection profile sharpness.
 *
 * Sign convention: positive returned `angleDeg` means rotating the image clockwise by
 * `angleDeg` (via `applyFineDeskewRotation`) straightens the text lines.
 */
export function detectFineDeskewAngle(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): { angleDeg: number; confidence: number } {
  if (width < 24 || height < 24) return { angleDeg: 0, confidence: 0 };

  // Downsample to <= 220px wide for fast (<15ms) coarse-to-fine sweep
  const scale = Math.min(1, 220 / width);
  const sw = Math.max(24, Math.round(width * scale));
  const sh = Math.max(24, Math.round(height * scale));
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
  // Extract dark ink / horizontal-edge active pixels (ignore outer 8% border to avoid desk frame bias)
  const marginX = Math.max(2, Math.floor(sw * 0.08));
  const marginY = Math.max(2, Math.floor(sh * 0.08));
  const inkPtsX: number[] = [];
  const inkPtsY: number[] = [];
  const cx = sw * 0.5;
  const cy = sh * 0.5;
  const inkCutoff = Math.min(205, meanLum - 22);

  for (let y = marginY; y < sh - marginY; y++) {
    const row = y * sw;
    for (let x = marginX; x < sw - marginX; x++) {
      const lum = gray[row + x];
      const vGrad = Math.abs(gray[row + sw + x] - gray[row - sw + x]);
      if (lum < inkCutoff || vGrad > 36) {
        inkPtsX.push(x - cx);
        inkPtsY.push(y - cy);
      }
    }
  }

  if (inkPtsX.length < 40) {
    return { angleDeg: 0, confidence: 0 };
  }

  // Subsample active points if dense so scoring stays under ~10ms
  const stride = Math.max(1, Math.floor(inkPtsX.length / 4500));
  const numBins = Math.ceil(Math.hypot(sw, sh)) + 4;
  const halfBins = numBins >> 1;
  const bins = new Int32Array(numBins);

  // Score an angle `deg` (clockwise rotation applied to image: y' = x*sin(a) + y*cos(a))
  const scoreAngle = (deg: number): number => {
    bins.fill(0);
    const rad = (deg * Math.PI) / 180;
    const sinA = Math.sin(rad);
    const cosA = Math.cos(rad);
    for (let i = 0; i < inkPtsX.length; i += stride) {
      const ry = Math.round(inkPtsX[i] * sinA + inkPtsY[i] * cosA) + halfBins;
      if (ry >= 0 && ry < numBins) {
        bins[ry]++;
      }
    }
    // Sharp horizontal text lines create steep transitions between text rows and white gaps
    let energy = 0;
    for (let b = 1; b < numBins; b++) {
      const d = bins[b] - bins[b - 1];
      energy += d * d;
    }
    return energy;
  };

  // Coarse sweep: -15° to +15° in 1° steps
  let bestDeg = 0;
  let bestScore = -1;
  let scoreSum = 0;
  let scoreCount = 0;
  for (let deg = -15; deg <= 15; deg += 1) {
    const sc = scoreAngle(deg);
    scoreSum += sc;
    scoreCount++;
    if (sc > bestScore) {
      bestScore = sc;
      bestDeg = deg;
    }
  }

  // Fine sweep: ±1.25° around coarse peak in 0.25° increments
  const coarsePeak = bestDeg;
  for (let offset = -1.25; offset <= 1.25 + 1e-6; offset += 0.25) {
    const deg = Math.max(-15, Math.min(15, coarsePeak + offset));
    const sc = scoreAngle(deg);
    if (sc > bestScore) {
      bestScore = sc;
      bestDeg = deg;
    }
  }

  const avgScore = scoreSum / Math.max(1, scoreCount);
  const peakRatio = avgScore > 0 ? bestScore / avgScore : 1;
  const confidence = Math.max(0, Math.min(1, (peakRatio - 1.05) / 1.4));
  const rounded = Math.round(bestDeg * 4) / 4;

  // Avoid micro-rotations below 0.35° or low-confidence noise
  if (Math.abs(rounded) < 0.35 || confidence < 0.12) {
    return { angleDeg: 0, confidence };
  }
  return { angleDeg: rounded, confidence };
}

/**
 * Applies a smooth bilinear clockwise rotation by `angleDeg` (-15..+15) around the page center,
 * filling out-of-bounds margins cleanly with the page's estimated paper border luminance.
 */
export function applyFineDeskewRotation(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  angleDeg: number
): Uint8ClampedArray {
  if (!Number.isFinite(angleDeg) || Math.abs(angleDeg) < 0.05) {
    return rgba;
  }

  const clampedDeg = Math.max(-15, Math.min(15, angleDeg));
  const rad = (clampedDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);
  const cx = (width - 1) * 0.5;
  const cy = (height - 1) * 0.5;

  // Estimate clean paper fill color from bright border samples
  let fillR = 252;
  let fillG = 252;
  let fillB = 252;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let count = 0;
  const stepX = Math.max(1, Math.floor(width / 32));
  for (let x = 0; x < width; x += stepX) {
    for (const y of [1, height - 2]) {
      const p = (Math.max(0, Math.min(height - 1, y)) * width + x) * 4;
      const lum = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
      if (lum > 180) {
        sumR += rgba[p];
        sumG += rgba[p + 1];
        sumB += rgba[p + 2];
        count++;
      }
    }
  }
  if (count > 4) {
    fillR = Math.round(sumR / count);
    fillG = Math.round(sumG / count);
    fillB = Math.round(sumB / count);
  }

  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const dy = y - cy;
    for (let x = 0; x < width; x++) {
      const dx = x - cx;
      // Inverse map from destination clockwise-rotated pixel back to source
      const sx = dx * cosA + dy * sinA + cx;
      const sy = -dx * sinA + dy * cosA + cy;
      const di = (y * width + x) * 4;

      if (sx < 0 || sy < 0 || sx >= width - 1 || sy >= height - 1) {
        out[di] = fillR;
        out[di + 1] = fillG;
        out[di + 2] = fillB;
        out[di + 3] = 255;
        continue;
      }

      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const fx = sx - x0;
      const fy = sy - y0;
      const fx1 = 1 - fx;
      const fy1 = 1 - fy;

      const s00 = (y0 * width + x0) * 4;
      const s10 = s00 + 4;
      const s01 = s00 + width * 4;
      const s11 = s01 + 4;

      const w00 = fx1 * fy1;
      const w10 = fx * fy1;
      const w01 = fx1 * fy;
      const w11 = fx * fy;

      out[di] = clampByte(rgba[s00] * w00 + rgba[s10] * w10 + rgba[s01] * w01 + rgba[s11] * w11);
      out[di + 1] = clampByte(
        rgba[s00 + 1] * w00 + rgba[s10 + 1] * w10 + rgba[s01 + 1] * w01 + rgba[s11 + 1] * w11
      );
      out[di + 2] = clampByte(
        rgba[s00 + 2] * w00 + rgba[s10 + 2] * w10 + rgba[s01 + 2] * w01 + rgba[s11 + 2] * w11
      );
      out[di + 3] = 255;
    }
  }
  return out;
}

/**
 * Suppresses localized specular lamp reflections & glossy hotspots (glareReduction: 0..100)
 * on laminated IDs, glossy receipts, and coated paper while keeping clean paper margins crisp.
 *
 * Uses O(1) integral-image wide context comparison to detect localized bright low-chroma
 * glare lobes (`lum > 224` exceeding surrounding contextual paper/card luminance), compresses
 * the specular excess back toward local tone, and gently restores local ink contrast inside
 * glare halos.
 */
export function applySpecularGlareReduction(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  strength: number
): Uint8ClampedArray {
  const s = Math.max(0, Math.min(100, strength)) / 100;
  if (s <= 0.02 || width < 8 || height < 8) return rgba;

  const stride = width + 1;
  const intLum = new Float64Array(stride * (height + 1));
  const intR = new Float64Array(stride * (height + 1));
  const intG = new Float64Array(stride * (height + 1));
  const intB = new Float64Array(stride * (height + 1));

  for (let y = 0; y < height; y++) {
    let rowL = 0;
    let rowR = 0;
    let rowG = 0;
    let rowB = 0;
    const prevRow = y * stride;
    const curRow = (y + 1) * stride;
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      const r = rgba[p];
      const g = rgba[p + 1];
      const b = rgba[p + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      rowL += lum;
      rowR += r;
      rowG += g;
      rowB += b;
      intLum[curRow + x + 1] = intLum[prevRow + x + 1] + rowL;
      intR[curRow + x + 1] = intR[prevRow + x + 1] + rowR;
      intG[curRow + x + 1] = intG[prevRow + x + 1] + rowG;
      intB[curRow + x + 1] = intB[prevRow + x + 1] + rowB;
    }
  }

  const boxMean = (intImg: Float64Array, x: number, y: number, r: number): number => {
    const x0 = Math.max(0, x - r);
    const y0 = Math.max(0, y - r);
    const x1 = Math.min(width - 1, x + r);
    const y1 = Math.min(height - 1, y + r);
    const area = (x1 - x0 + 1) * (y1 - y0 + 1);
    const sum =
      intImg[(y1 + 1) * stride + (x1 + 1)] -
      intImg[y0 * stride + (x1 + 1)] -
      intImg[(y1 + 1) * stride + x0] +
      intImg[y0 * stride + x0];
    return sum / area;
  };

  // Wide contextual radius captures surrounding glossy surface outside the specular reflection
  const wideR = Math.max(14, Math.min(56, Math.round(Math.min(width, height) * 0.14)));
  const fineR = Math.max(3, Math.min(8, Math.round(wideR * 0.18)));

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      const r = rgba[p];
      const g = rgba[p + 1];
      const b = rgba[p + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);

      // Only act on bright, low-chroma glare candidates
      if (lum < 210 || chroma > 38) continue;

      const ctxLum = boxMean(intLum, x, y, wideR);
      const excess = lum - ctxLum;
      // A true specular hotspot is noticeably brighter than its broader neighborhood (excess > 12)
      if (excess <= 12) continue;

      const lumWeight = Math.min(1, (lum - 210) / 38);
      const chromaWeight = Math.max(0, 1 - chroma / 40);
      const excessWeight = Math.min(1, (excess - 12) / 55);
      const glareMask = lumWeight * chromaWeight * excessWeight * s;
      if (glareMask <= 0.01) continue;

      const ctxR = boxMean(intR, x, y, wideR);
      const ctxG = boxMean(intG, x, y, wideR);
      const ctxB = boxMean(intB, x, y, wideR);
      const localFineLum = boxMean(intLum, x, y, fineR);

      // Pull blown-out specular peak back toward surrounding surface tone while preserving micro-detail
      const detailDelta = (lum - localFineLum) * (1 + 0.85 * glareMask);
      const targetR = ctxR + detailDelta;
      const targetG = ctxG + detailDelta;
      const targetB = ctxB + detailDelta;

      const blend = Math.min(0.86, glareMask * 0.92);
      rgba[p] = clampByte(r * (1 - blend) + targetR * blend);
      rgba[p + 1] = clampByte(g * (1 - blend) + targetG * blend);
      rgba[p + 2] = clampByte(b * (1 - blend) + targetB * blend);
    }
  }
  return rgba;
}
