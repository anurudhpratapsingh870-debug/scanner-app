import { loadImageElement } from './imageProcessor';
import { applyFineDeskewRotation, detectFineDeskewAngle } from './deskewAndGlare';

export interface RgbaFrame {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
}

export interface VerticalSeamMatch {
  overlapPx: number;
  shiftX: number;
  confidence: number; // 0..1 ZNCC correlation
  seamRowInOverlap: number; // minimum-error row inside the overlap zone for clean feather blending
}

export interface StitchedReceiptResult {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  seams: VerticalSeamMatch[];
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

/**
 * Computes a horizontal-gradient + inverted-luminance feature buffer for robust receipt
 * template matching (strong on text characters & prices, invariant to blank thermal paper).
 */
function buildReceiptMatchFeatures(rgba: Uint8ClampedArray, width: number, height: number): Float32Array {
  const feat = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const p = (row + x) * 4;
      const lum = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
      // Ink depression below white paper (high value on text strokes)
      const ink = Math.max(0, 245 - lum);
      const pPrev = (row + Math.max(0, x - 1)) * 4;
      const lumPrev = 0.299 * rgba[pPrev] + 0.587 * rgba[pPrev + 1] + 0.114 * rgba[pPrev + 2];
      const gx = Math.abs(lum - lumPrev);
      feat[row + x] = ink * 0.75 + gx * 0.85;
    }
  }
  return feat;
}

/**
 * Coarse-to-Fine Zero-Mean Normalized Cross-Correlation (ZNCC) vertical overlap matcher.
 * Finds exact vertical overlap height (`overlapPx`), horizontal hand-drift (`shiftX`),
 * match confidence (`0..1`), and the minimum-error horizontal seam row (typically a white gap
 * between receipt line items so no text line is ever cut in half).
 */
export function computeVerticalOverlapRgba(
  top: RgbaFrame,
  bottom: RgbaFrame
): VerticalSeamMatch {
  const width = Math.min(top.width, bottom.width);
  const minOverlap = Math.max(18, Math.round(Math.min(top.height, bottom.height) * 0.1));
  const maxOverlap = Math.max(
    minOverlap + 8,
    Math.round(Math.min(top.height, bottom.height) * 0.55)
  );
  const maxShiftX = Math.max(6, Math.min(18, Math.round(width * 0.045)));

  const featTop = buildReceiptMatchFeatures(top.rgba, top.width, top.height);
  const featBot = buildReceiptMatchFeatures(bottom.rgba, bottom.width, bottom.height);

  // Build lightly smoothed feature maps for coarse search so thin 4-6px receipt text lines
  // remain correlated across ±1-2px coarse steps (classic scale-space coarse-to-fine matching)
  const smoothFeat = (src: Float32Array, w: number, h: number): Float32Array => {
    const tmp = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const xl = Math.max(0, x - 1);
        const xr = Math.min(w - 1, x + 1);
        tmp[row + x] = 0.25 * src[row + xl] + 0.5 * src[row + x] + 0.25 * src[row + xr];
      }
    }
    const dst = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const yu = Math.max(0, y - 1) * w;
      const yc = y * w;
      const yd = Math.min(h - 1, y + 1) * w;
      for (let x = 0; x < w; x++) {
        dst[yc + x] = 0.25 * tmp[yu + x] + 0.5 * tmp[yc + x] + 0.25 * tmp[yd + x];
      }
    }
    return dst;
  };

  const featTopCoarse = smoothFeat(featTop, top.width, top.height);
  const featBotCoarse = smoothFeat(featBot, bottom.width, bottom.height);

  // Use central 82% width to avoid receipt table edge noise
  const xStart = Math.max(maxShiftX + 2, Math.floor(width * 0.09));
  const xEnd = Math.min(width - maxShiftX - 2, Math.ceil(width * 0.91));

  const scoreCandidate = (
    fTop: Float32Array,
    fBot: Float32Array,
    overlap: number,
    shiftX: number,
    stepX: number,
    stepY: number
  ): number => {
    const topStartY = top.height - overlap;
    let sumA = 0;
    let sumB = 0;
    let sumAA = 0;
    let sumBB = 0;
    let sumAB = 0;
    let count = 0;

    for (let ry = 0; ry < overlap; ry += stepY) {
      const ty = topStartY + ry;
      const by = ry;
      if (ty < 0 || ty >= top.height || by < 0 || by >= bottom.height) continue;
      const tRow = ty * top.width;
      const bRow = by * bottom.width;
      for (let x = xStart; x < xEnd; x += stepX) {
        const bx = x - shiftX;
        if (bx < 0 || bx >= bottom.width) continue;
        const a = fTop[tRow + x];
        const b = fBot[bRow + bx];
        sumA += a;
        sumB += b;
        sumAA += a * a;
        sumBB += b * b;
        sumAB += a * b;
        count++;
      }
    }

    if (count < 24) return -1;
    const meanA = sumA / count;
    const meanB = sumB / count;
    const varA = sumAA - count * meanA * meanA;
    const varB = sumBB - count * meanB * meanB;
    if (varA < 1e-3 || varB < 1e-3) return -1;
    const cov = sumAB - count * meanA * meanB;
    return cov / Math.sqrt(varA * varB);
  };

  // Coarse search with overlap-support weighting so multi-line overlaps always outrank
  // accidental single-line ties at tiny overlap depths
  const stepXCoarse = Math.max(2, Math.floor((xEnd - xStart) / 64));
  const stepYCoarse = Math.max(1, Math.floor(maxOverlap / 72));
  const ovStepCoarse = maxOverlap - minOverlap <= 120 ? 2 : 3;
  const supportWeight = (ov: number) => 0.78 + 0.22 * Math.min(1, ov / Math.max(1, minOverlap * 2.5));

  interface CoarsePeak {
    ov: number;
    sx: number;
    weighted: number;
  }
  const topPeaks: CoarsePeak[] = [];

  for (let ov = minOverlap; ov <= maxOverlap; ov += ovStepCoarse) {
    const sw = supportWeight(ov);
    let rowBestWeighted = -1;
    let rowBestSx = 0;
    for (let sx = -maxShiftX; sx <= maxShiftX; sx += 2) {
      const zncc = scoreCandidate(featTopCoarse, featBotCoarse, ov, sx, stepXCoarse, stepYCoarse);
      const weighted = zncc > 0 ? zncc * sw : zncc;
      if (weighted > rowBestWeighted) {
        rowBestWeighted = weighted;
        rowBestSx = sx;
      }
    }
    if (rowBestWeighted > 0.25) {
      topPeaks.push({ ov, sx: rowBestSx, weighted: rowBestWeighted });
    }
  }

  // Pick up to 3 well-separated coarse peaks (at least 8px apart in overlap) for exact 1px refinement
  topPeaks.sort((a, b) => b.weighted - a.weighted);
  const refinedSeeds: CoarsePeak[] = [];
  for (const peak of topPeaks) {
    if (refinedSeeds.every((s) => Math.abs(s.ov - peak.ov) >= 8)) {
      refinedSeeds.push(peak);
      if (refinedSeeds.length >= 3) break;
    }
  }
  if (refinedSeeds.length === 0) {
    refinedSeeds.push({ ov: Math.round((minOverlap + maxOverlap) * 0.35), sx: 0, weighted: 0 });
  }

  // Exact 1px unblurred refinement around top coarse peaks
  const stepXFine = Math.max(1, Math.floor((xEnd - xStart) / 110));
  let bestOverlap = refinedSeeds[0].ov;
  let bestShiftX = refinedSeeds[0].sx;
  let bestZncc = -1;
  let bestWeighted = -1;

  for (const seed of refinedSeeds) {
    for (let ov = Math.max(minOverlap, seed.ov - 4); ov <= Math.min(maxOverlap, seed.ov + 4); ov++) {
      const sw = supportWeight(ov);
      for (
        let sx = Math.max(-maxShiftX, seed.sx - 3);
        sx <= Math.min(maxShiftX, seed.sx + 3);
        sx++
      ) {
        const zncc = scoreCandidate(featTop, featBot, ov, sx, stepXFine, 1);
        const weighted = zncc > 0 ? zncc * sw : zncc;
        if (weighted > bestWeighted) {
          bestWeighted = weighted;
          bestZncc = zncc;
          bestOverlap = ov;
          bestShiftX = sx;
        }
      }
    }
  }

  // Find minimum-error + quietest (inter-line whitespace) seam row inside the middle 70% of the overlap
  const margin = Math.max(4, Math.floor(bestOverlap * 0.15));
  let bestSeamRow = bestOverlap >> 1;
  let minSeamCost = Infinity;
  const topStartY = top.height - bestOverlap;

  for (let ry = margin; ry <= bestOverlap - margin; ry++) {
    const ty = topStartY + ry;
    const by = ry;
    if (ty < 0 || ty >= top.height || by < 0 || by >= bottom.height) continue;
    let diffSum = 0;
    let inkEnergy = 0;
    let cnt = 0;
    for (let x = xStart; x < xEnd; x += 2) {
      const bx = x - bestShiftX;
      if (bx < 0 || bx >= bottom.width) continue;
      const tp = (ty * top.width + x) * 4;
      const bp = (by * bottom.width + bx) * 4;
      const d =
        Math.abs(top.rgba[tp] - bottom.rgba[bp]) +
        Math.abs(top.rgba[tp + 1] - bottom.rgba[bp + 1]) +
        Math.abs(top.rgba[tp + 2] - bottom.rgba[bp + 2]);
      diffSum += d;
      inkEnergy += featTop[ty * top.width + x] + featBot[by * bottom.width + bx];
      cnt++;
    }
    const cost = (diffSum + inkEnergy * 0.35) / Math.max(1, cnt);
    if (cost < minSeamCost) {
      minSeamCost = cost;
      bestSeamRow = ry;
    }
  }

  return {
    overlapPx: bestOverlap,
    shiftX: bestShiftX,
    confidence: Math.max(0, Math.min(1, bestZncc)),
    seamRowInOverlap: bestSeamRow,
  };
}

/**
 * Pure typed-array Long-Receipt Panorama Stitcher.
 * Aligns 2+ overlapping vertical receipt frames using ZNCC overlap estimation,
 * equalizes lighting exposure across seams, and performs feathered linear blending
 * centered on the minimum-error inter-line seam row.
 */
export function stitchRgbaFramesVertically(
  frames: RgbaFrame[],
  manualOverlapOverrides?: Record<number, number>
): StitchedReceiptResult {
  if (frames.length === 0) {
    return { rgba: new Uint8ClampedArray(0), width: 0, height: 0, seams: [] };
  }
  if (frames.length === 1) {
    return {
      rgba: new Uint8ClampedArray(frames[0].rgba),
      width: frames[0].width,
      height: frames[0].height,
      seams: [],
    };
  }

  const width = frames[0].width;
  const seams: VerticalSeamMatch[] = [];
  const yOffsets: number[] = [0];
  const cumShiftX: number[] = [0];

  for (let i = 1; i < frames.length; i++) {
    const prev = frames[i - 1];
    const curr = frames[i];
    const match = computeVerticalOverlapRgba(prev, curr);
    const override = manualOverlapOverrides?.[i - 1];
    const overlapPx =
      typeof override === 'number' && override >= 0
        ? Math.max(0, Math.min(Math.min(prev.height, curr.height) - 8, Math.round(override)))
        : match.overlapPx;
    const seam: VerticalSeamMatch = {
      ...match,
      overlapPx,
      seamRowInOverlap: Math.min(Math.max(0, match.seamRowInOverlap), Math.max(0, overlapPx - 1)),
    };
    seams.push(seam);
    yOffsets.push(yOffsets[i - 1] + prev.height - overlapPx);
    cumShiftX.push(Math.max(-24, Math.min(24, cumShiftX[i - 1] + seam.shiftX)));
  }

  const totalHeight = yOffsets[frames.length - 1] + frames[frames.length - 1].height;
  const out = new Uint8ClampedArray(width * totalHeight * 4);
  // Fill clean paper background for tiny shifted margins
  for (let i = 0; i < out.length; i += 4) {
    out[i] = 248;
    out[i + 1] = 248;
    out[i + 2] = 246;
    out[i + 3] = 255;
  }

  // Copy Frame 0 directly
  const f0 = frames[0];
  for (let y = 0; y < f0.height; y++) {
    for (let x = 0; x < Math.min(width, f0.width); x++) {
      const si = (y * f0.width + x) * 4;
      const di = (y * width + x) * 4;
      out[di] = f0.rgba[si];
      out[di + 1] = f0.rgba[si + 1];
      out[di + 2] = f0.rgba[si + 2];
      out[di + 3] = 255;
    }
  }

  // Stitch each subsequent frame with exposure matching & feathered minimum-error seam blending
  for (let i = 1; i < frames.length; i++) {
    const curr = frames[i];
    const seam = seams[i - 1];
    const baseY = yOffsets[i];
    const shiftX = cumShiftX[i];
    const overlap = seam.overlapPx;
    const seamCenter = seam.seamRowInOverlap;
    const featherHalf = Math.max(4, Math.min(14, Math.floor(overlap * 0.25)));

    // Estimate exposure ratio between existing canvas & incoming frame inside overlap band
    let sumTop = 0;
    let sumBot = 0;
    let cnt = 0;
    for (let ry = 0; ry < overlap; ry += 2) {
      const dy = baseY + ry;
      if (dy < 0 || dy >= totalHeight) continue;
      for (let x = Math.floor(width * 0.15); x < Math.ceil(width * 0.85); x += 4) {
        const sx = x - shiftX;
        if (sx < 0 || sx >= curr.width) continue;
        const di = (dy * width + x) * 4;
        const si = (ry * curr.width + sx) * 4;
        sumTop += 0.299 * out[di] + 0.587 * out[di + 1] + 0.114 * out[di + 2];
        sumBot += 0.299 * curr.rgba[si] + 0.587 * curr.rgba[si + 1] + 0.114 * curr.rgba[si + 2];
        cnt++;
      }
    }
    const gain = cnt > 20 ? Math.max(0.84, Math.min(1.18, sumTop / Math.max(1, sumBot))) : 1;

    for (let ry = 0; ry < curr.height; ry++) {
      const dy = baseY + ry;
      if (dy < 0 || dy >= totalHeight) continue;

      let alpha: number;
      if (ry < seamCenter - featherHalf) {
        alpha = 0; // Keep upper frame cleanly
      } else if (ry > seamCenter + featherHalf) {
        alpha = 1; // Switch completely to lower frame
      } else {
        const t = (ry - (seamCenter - featherHalf)) / Math.max(1, featherHalf * 2);
        alpha = t * t * (3 - 2 * t);
      }

      if (alpha <= 0.001) continue;

      // Gently decay exposure gain down the frame so far bottom retains natural contrast
      const gainBlend = ry < overlap ? gain : 1 + (gain - 1) * Math.max(0, 1 - (ry - overlap) / Math.max(40, curr.height * 0.35));

      for (let x = 0; x < width; x++) {
        const sx = x - shiftX;
        if (sx < 0 || sx >= curr.width) continue;
        const si = (ry * curr.width + sx) * 4;
        const di = (dy * width + x) * 4;
        const br = clampByte(curr.rgba[si] * gainBlend);
        const bg = clampByte(curr.rgba[si + 1] * gainBlend);
        const bb = clampByte(curr.rgba[si + 2] * gainBlend);

        if (alpha >= 0.999) {
          out[di] = br;
          out[di + 1] = bg;
          out[di + 2] = bb;
          out[di + 3] = 255;
        } else {
          out[di] = clampByte(out[di] * (1 - alpha) + br * alpha);
          out[di + 1] = clampByte(out[di + 1] * (1 - alpha) + bg * alpha);
          out[di + 2] = clampByte(out[di + 2] * (1 - alpha) + bb * alpha);
          out[di + 3] = 255;
        }
      }
    }
  }

  return { rgba: out, width, height: totalHeight, seams };
}

/**
 * Measures the horizontal ink span width in a vertical slice of a receipt frame.
 * Returns null if insufficient text ink is found.
 */
function measureHorizontalInkSpan(
  frame: RgbaFrame,
  yStart: number,
  yEnd: number
): number | null {
  const xMinBound = Math.floor(frame.width * 0.04);
  const xMaxBound = Math.ceil(frame.width * 0.96);
  const xs: number[] = [];
  for (let y = Math.max(0, yStart); y < Math.min(frame.height, yEnd); y += 2) {
    const row = y * frame.width;
    for (let x = xMinBound; x < xMaxBound; x += 2) {
      const p = (row + x) * 4;
      const lum = 0.299 * frame.rgba[p] + 0.587 * frame.rgba[p + 1] + 0.114 * frame.rgba[p + 2];
      if (lum < 165) {
        xs.push(x);
      }
    }
  }
  if (xs.length < 90) return null;
  xs.sort((a, b) => a - b);
  const p5 = xs[Math.floor(xs.length * 0.05)];
  const p95 = xs[Math.min(xs.length - 1, Math.floor(xs.length * 0.95))];
  const span = p95 - p5;
  return span > frame.width * 0.25 ? span : null;
}

/**
 * Corrects subtle ±2%..7% horizontal scale drift caused by moving the phone slightly
 * closer or farther between consecutive long-receipt shots.
 */
function normalizeFrameScaleDrift(prev: RgbaFrame, curr: RgbaFrame): RgbaFrame {
  const prevSpan = measureHorizontalInkSpan(
    prev,
    Math.floor(prev.height * 0.62),
    prev.height
  );
  const currSpan = measureHorizontalInkSpan(
    curr,
    0,
    Math.ceil(curr.height * 0.38)
  );
  if (!prevSpan || !currSpan) return curr;

  const scaleRatio = prevSpan / currSpan;
  if (Math.abs(scaleRatio - 1) < 0.02 || Math.abs(scaleRatio - 1) > 0.075) {
    return curr;
  }

  const w = curr.width;
  const h = curr.height;
  const cx = (w - 1) * 0.5;
  const invScale = 1 / scaleRatio;
  const out = new Uint8ClampedArray(curr.rgba.length);

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const sx = (x - cx) * invScale + cx;
      const di = (row + x) * 4;
      if (sx < 0 || sx >= w - 1) {
        const clampedX = sx < 0 ? 0 : w - 1;
        const si = (row + clampedX) * 4;
        out[di] = curr.rgba[si];
        out[di + 1] = curr.rgba[si + 1];
        out[di + 2] = curr.rgba[si + 2];
        out[di + 3] = 255;
        continue;
      }
      const x0 = Math.floor(sx);
      const fx = sx - x0;
      const fx1 = 1 - fx;
      const s0 = (row + x0) * 4;
      const s1 = s0 + 4;
      out[di] = clampByte(curr.rgba[s0] * fx1 + curr.rgba[s1] * fx);
      out[di + 1] = clampByte(curr.rgba[s0 + 1] * fx1 + curr.rgba[s1 + 1] * fx);
      out[di + 2] = clampByte(curr.rgba[s0 + 2] * fx1 + curr.rgba[s1 + 2] * fx);
      out[di + 3] = 255;
    }
  }
  return { rgba: out, width: w, height: h };
}

/**
 * Browser Canvas wrapper: loads 2+ overlapping receipt data URLs, normalizes widths,
 * auto-deskews tilted frames, corrects subtle scale drift, runs ZNCC panorama stitching,
 * and returns the seamless composite data URL + seam info.
 */
export async function stitchReceiptDataUrls(
  dataUrls: string[],
  manualOverlapOverrides?: Record<number, number>,
  options?: { autoDeskew?: boolean }
): Promise<{
  dataUrl: string;
  width: number;
  height: number;
  seams: VerticalSeamMatch[];
}> {
  const imgs = await Promise.all(dataUrls.map((url) => loadImageElement(url)));
  if (imgs.length === 0) {
    return { dataUrl: '', width: 0, height: 0, seams: [] };
  }

  const shouldDeskew = options?.autoDeskew !== false;
  const targetW = Math.max(240, Math.min(920, imgs[0].naturalWidth || imgs[0].width));
  const rawFrames: RgbaFrame[] = imgs.map((img) => {
    const srcW = img.naturalWidth || img.width;
    const srcH = img.naturalHeight || img.height;
    const h = Math.max(60, Math.round((srcH / Math.max(1, srcW)) * targetW));
    const c = document.createElement('canvas');
    c.width = targetW;
    c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx?.drawImage(img, 0, 0, targetW, h);
    const id = ctx?.getImageData(0, 0, targetW, h);
    c.width = 0;
    c.height = 0;
    let rgba: Uint8ClampedArray = id ? new Uint8ClampedArray(id.data) : new Uint8ClampedArray(targetW * h * 4);
    if (shouldDeskew) {
      const det = detectFineDeskewAngle(rgba, targetW, h);
      if (Math.abs(det.angleDeg) >= 0.4 && Math.abs(det.angleDeg) <= 7.0 && det.confidence >= 0.28) {
        rgba = applyFineDeskewRotation(rgba, targetW, h, det.angleDeg);
      }
    }
    return {
      rgba,
      width: targetW,
      height: h,
    };
  });

  // Normalize subtle ±2%..7% hand-distance scale drift between consecutive frames
  const frames: RgbaFrame[] = rawFrames.length > 0 ? [rawFrames[0]] : [];
  for (let i = 1; i < rawFrames.length; i++) {
    frames.push(normalizeFrameScaleDrift(frames[i - 1], rawFrames[i]));
  }

  const stitched = stitchRgbaFramesVertically(frames, manualOverlapOverrides);
  const outCanvas = document.createElement('canvas');
  outCanvas.width = stitched.width;
  outCanvas.height = stitched.height;
  const outCtx = outCanvas.getContext('2d');
  if (outCtx) {
    outCtx.putImageData(new ImageData(new Uint8ClampedArray(stitched.rgba), stitched.width, stitched.height), 0, 0);
  }
  const dataUrl = outCanvas.toDataURL('image/jpeg', 0.93);
  outCanvas.width = 0;
  outCanvas.height = 0;

  return {
    dataUrl,
    width: stitched.width,
    height: stitched.height,
    seams: stitched.seams,
  };
}

/**
 * Generates 3 genuinely overlapping vertical frames of a tall pharmacy/grocery receipt
 * (with realistic 5px horizontal drift & subtle brightness shift) so users can test
 * real ZNCC long-receipt stitching immediately.
 */
export function renderLongReceiptDemoFrames(): string[] {
  const fullW = 480;
  const fullH = 1120;
  const master = document.createElement('canvas');
  master.width = fullW;
  master.height = fullH;
  const ctx = master.getContext('2d');
  if (!ctx) return [];

  ctx.fillStyle = '#F7F5EE';
  ctx.fillRect(0, 0, fullW, fullH);

  ctx.fillStyle = '#1C1C1E';
  ctx.textAlign = 'center';
  ctx.font = 'bold 24px monospace';
  ctx.fillText('METRO FRESH SUPERMARKET', fullW / 2, 68);
  ctx.font = '14px monospace';
  ctx.fillStyle = '#4B5563';
  ctx.fillText('420 MARKET BLVD · STORE #184', fullW / 2, 92);
  ctx.fillText('2026-12-08  16:42  REG 04', fullW / 2, 112);

  const drawRule = (y: number) => {
    ctx.strokeStyle = '#9CA3AF';
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.moveTo(32, y);
    ctx.lineTo(fullW - 32, y);
    ctx.stroke();
    ctx.setLineDash([]);
  };

  drawRule(124);

  const lines: [string, string][] = [
    ['01 ORGANIC BANANAS 2.1LB', '$2.94'],
    ['02 FREE RANGE EGGS 12CT', '$6.49'],
    ['03 ARTISAN SOURDOUGH LOAF', '$5.75'],
    ['04 EXTRA VIRGIN OLIVE OIL', '$14.99'],
    ['05 ROMA TOMATOES 1.5LB', '$3.85'],
    ['06 GREEK YOGURT PLAIN 32OZ', '$6.29'],
    ['07 WILD SALMON FILLET', '$18.40'],
    ['08 BABY SPINACH CLAMSHELL', '$4.15'],
    ['09 ROASTED ALMONDS 16OZ', '$8.90'],
    ['10 SPARKLING WATER 12PK', '$6.50'],
    ['11 HONEYCRISP APPLES 3LB', '$7.45'],
    ['12 AGED CHEDDAR BLOCK', '$5.80'],
    ['13 GARLIC HERB HUMMUS', '$4.49'],
    ['14 ESPRESSO WHOLE BEAN', '$13.25'],
    ['15 DARK CHOCOLATE 72%', '$3.99'],
    ['16 PAPER TOWELS 6-ROLL', '$11.49'],
    ['17 DISH SOAP CITRUS', '$4.29'],
    ['18 FRESH BASIL BUNCH', '$2.99'],
  ];

  ctx.font = '16px monospace';
  ctx.fillStyle = '#18181B';
  let y = 164;
  for (const [label, price] of lines) {
    ctx.textAlign = 'left';
    ctx.fillText(label, 34, y);
    ctx.textAlign = 'right';
    ctx.fillText(price, fullW - 34, y);
    y += 42;
  }

  drawRule(y + 6);
  ctx.font = '16px monospace';
  ctx.fillStyle = '#3F3F46';
  ctx.textAlign = 'left';
  ctx.fillText('SUBTOTAL (18 ITEMS)', 34, y + 40);
  ctx.textAlign = 'right';
  ctx.fillText('$132.01', fullW - 34, y + 40);

  ctx.textAlign = 'left';
  ctx.fillText('SALES TAX (6.5%)', 34, y + 72);
  ctx.textAlign = 'right';
  ctx.fillText('$8.58', fullW - 34, y + 72);

  drawRule(y + 92);
  ctx.font = 'bold 22px monospace';
  ctx.fillStyle = '#09090B';
  ctx.textAlign = 'left';
  ctx.fillText('TOTAL PAID VISA', 34, y + 130);
  ctx.textAlign = 'right';
  ctx.fillText('$140.59', fullW - 34, y + 130);

  ctx.font = '13px monospace';
  ctx.fillStyle = '#52525B';
  ctx.textAlign = 'center';
  ctx.fillText('THANK YOU FOR SHOPPING LOCAL!', fullW / 2, y + 174);

  // Slice into 3 overlapping vertical camera shots (450px tall each, ~115px real overlap, tiny shiftX & lighting variation)
  const slices = [
    { startY: 0, h: 450, shiftX: 0, tint: 1.0 },
    { startY: 335, h: 450, shiftX: 4, tint: 0.96 },
    { startY: 670, h: 450, shiftX: -3, tint: 1.02 },
  ];

  const urls = slices.map((sl) => {
    const sc = document.createElement('canvas');
    sc.width = fullW;
    sc.height = sl.h;
    const sctx = sc.getContext('2d');
    if (sctx) {
      sctx.fillStyle = '#F7F5EE';
      sctx.fillRect(0, 0, fullW, sl.h);
      sctx.drawImage(master, 0, sl.startY, fullW, sl.h, sl.shiftX, 0, fullW, sl.h);
      if (Math.abs(sl.tint - 1) > 0.005) {
        const imgData = sctx.getImageData(0, 0, fullW, sl.h);
        for (let i = 0; i < imgData.data.length; i += 4) {
          imgData.data[i] = clampByte(imgData.data[i] * sl.tint);
          imgData.data[i + 1] = clampByte(imgData.data[i + 1] * sl.tint);
          imgData.data[i + 2] = clampByte(imgData.data[i + 2] * sl.tint);
        }
        sctx.putImageData(imgData, 0, 0);
      }
    }
    const url = sc.toDataURL('image/jpeg', 0.92);
    sc.width = 0;
    sc.height = 0;
    return url;
  });

  master.width = 0;
  master.height = 0;
  return urls;
}
