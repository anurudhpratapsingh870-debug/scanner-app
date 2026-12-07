import type { CaptureQualityMetrics, Point, QuadPoints } from '../types/document';

export const FULL_FRAME_QUAD: QuadPoints = [
  { x: 0.04, y: 0.04 },
  { x: 0.96, y: 0.04 },
  { x: 0.96, y: 0.96 },
  { x: 0.04, y: 0.96 },
];

export const IDENTITY_QUAD: QuadPoints = [
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
];

/**
 * Orders 4 arbitrary 2D points into [topLeft, topRight, bottomRight, bottomLeft].
 */
export function orderQuadPoints(points: Point[]): QuadPoints {
  if (points.length !== 4) {
    throw new Error(`Expected 4 points, received ${points.length}`);
  }
  const pts = points.map((p) => ({ x: p.x, y: p.y }));
  // Sort by y ascending; top two have smaller y, bottom two have larger y
  const byY = [...pts].sort((a, b) => a.y - b.y);
  const topTwo = byY.slice(0, 2).sort((a, b) => a.x - b.x);
  const bottomTwo = byY.slice(2, 4).sort((a, b) => a.x - b.x);
  return [topTwo[0], topTwo[1], bottomTwo[1], bottomTwo[0]];
}

/**
 * Computes the Euclidean distance between two points.
 */
export function dist(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Solves an 8x8 linear system A * x = b using Gaussian elimination with partial pivoting.
 * Returns the 9-element 3x3 projective homography matrix [h0..h7, 1] mapping src -> dst.
 */
export function computeHomography(src: QuadPoints, dst: QuadPoints): number[] {
  const A: number[][] = [];
  const b: number[] = [];

  for (let i = 0; i < 4; i++) {
    const sx = src[i].x;
    const sy = src[i].y;
    const dx = dst[i].x;
    const dy = dst[i].y;

    A.push([sx, sy, 1, 0, 0, 0, -dx * sx, -dx * sy]);
    b.push(dx);

    A.push([0, 0, 0, sx, sy, 1, -dy * sx, -dy * sy]);
    b.push(dy);
  }

  const n = 8;
  for (let col = 0; col < n; col++) {
    // Partial pivot
    let maxRow = col;
    let maxVal = Math.abs(A[col][col]);
    for (let row = col + 1; row < n; row++) {
      const val = Math.abs(A[row][col]);
      if (val > maxVal) {
        maxVal = val;
        maxRow = row;
      }
    }

    if (maxVal < 1e-12) {
      // Degenerate quad — fall back to identity transform
      return [1, 0, 0, 0, 1, 0, 0, 0, 1];
    }

    if (maxRow !== col) {
      [A[col], A[maxRow]] = [A[maxRow], A[col]];
      [b[col], b[maxRow]] = [b[maxRow], b[col]];
    }

    const pivot = A[col][col];
    for (let j = col; j < n; j++) {
      A[col][j] /= pivot;
    }
    b[col] /= pivot;

    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = A[row][col];
      if (Math.abs(factor) < 1e-15) continue;
      for (let j = col; j < n; j++) {
        A[row][j] -= factor * A[col][j];
      }
      b[row] -= factor * b[col];
    }
  }

  return [b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], 1];
}

/**
 * Applies a 3x3 homography matrix H to point (x, y).
 */
export function applyHomography(H: number[], x: number, y: number): Point {
  const denom = H[6] * x + H[7] * y + H[8];
  if (Math.abs(denom) < 1e-12) {
    return { x, y };
  }
  return {
    x: (H[0] * x + H[1] * y + H[2]) / denom,
    y: (H[3] * x + H[4] * y + H[5]) / denom,
  };
}

/**
 * Computes geometrically faithful output dimensions for a warped document quad.
 */
export function computeOutputDimensions(
  normalizedQuad: QuadPoints,
  srcWidth: number,
  srcHeight: number,
  maxDim = 1800
): { width: number; height: number } {
  const pxQuad = normalizedQuad.map((p) => ({
    x: p.x * srcWidth,
    y: p.y * srcHeight,
  })) as QuadPoints;

  const topWidth = dist(pxQuad[0], pxQuad[1]);
  const bottomWidth = dist(pxQuad[3], pxQuad[2]);
  const leftHeight = dist(pxQuad[0], pxQuad[3]);
  const rightHeight = dist(pxQuad[1], pxQuad[2]);

  let outW = Math.max(120, Math.round(Math.max(topWidth, bottomWidth)));
  let outH = Math.max(120, Math.round(Math.max(leftHeight, rightHeight)));

  const longest = Math.max(outW, outH);
  if (longest > maxDim) {
    const scale = maxDim / longest;
    outW = Math.max(120, Math.round(outW * scale));
    outH = Math.max(120, Math.round(outH * scale));
  }

  return { width: outW, height: outH };
}

/**
 * Computes area ratio of a normalized quad (0..1) via the shoelace formula.
 */
export function computeQuadArea(quad: QuadPoints): number {
  let sum = 0;
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    sum += quad[i].x * quad[j].y - quad[j].x * quad[i].y;
  }
  return Math.abs(sum) * 0.5;
}

/**
 * Measures corner stability between consecutive frames (0 = unstable, 1 = completely still).
 */
export function computeQuadStability(prev: QuadPoints | null, curr: QuadPoints): number {
  if (!prev) return 0;
  let totalDrift = 0;
  for (let i = 0; i < 4; i++) {
    totalDrift += dist(prev[i], curr[i]);
  }
  const avgDrift = totalDrift / 4;
  return Math.max(0, Math.min(1, 1 - avgDrift / 0.045));
}

/**
 * Real document boundary detector operating on a grayscale luminance buffer.
 * Uses Sobel gradient magnitude + adaptive percentile edge selection + extreme corner fitting.
 */
export function detectDocumentQuadFromGrayscale(
  gray: Uint8Array,
  width: number,
  height: number
): { quad: QuadPoints; confidence: number } {
  if (width < 16 || height < 16 || gray.length < width * height) {
    return { quad: FULL_FRAME_QUAD, confidence: 0 };
  }

  // 1. Compute Sobel edge magnitude and luminance stats
  const edges = new Float32Array(width * height);
  let maxMag = 0;
  let sumMag = 0;
  let count = 0;

  // Exclude 2% outer border artifacts
  const marginX = Math.max(2, Math.floor(width * 0.02));
  const marginY = Math.max(2, Math.floor(height * 0.02));

  for (let y = marginY; y < height - marginY; y++) {
    const rowUp = (y - 1) * width;
    const rowMid = y * width;
    const rowDn = (y + 1) * width;
    for (let x = marginX; x < width - marginX; x++) {
      const gx =
        -gray[rowUp + x - 1] +
        gray[rowUp + x + 1] -
        2 * gray[rowMid + x - 1] +
        2 * gray[rowMid + x + 1] -
        gray[rowDn + x - 1] +
        gray[rowDn + x + 1];
      const gy =
        -gray[rowUp + x - 1] -
        2 * gray[rowUp + x] -
        gray[rowUp + x + 1] +
        gray[rowDn + x - 1] +
        2 * gray[rowDn + x] +
        gray[rowDn + x + 1];
      const mag = Math.hypot(gx, gy);
      edges[rowMid + x] = mag;
      if (mag > maxMag) maxMag = mag;
      sumMag += mag;
      count++;
    }
  }

  if (maxMag < 35 || count === 0) {
    return { quad: FULL_FRAME_QUAD, confidence: 0.1 };
  }

  const meanMag = sumMag / count;
  const threshold = Math.max(48, meanMag * 2.4, maxMag * 0.24);

  // 2. Find extreme corners (min x+y, max x-y, max x+y, min x-y) among strong boundary pixels
  let tl: Point = { x: width, y: height };
  let tr: Point = { x: 0, y: height };
  let br: Point = { x: 0, y: 0 };
  let bl: Point = { x: width, y: 0 };

  let minSum = Infinity;
  let maxDiff = -Infinity;
  let maxSum = -Infinity;
  let minDiff = Infinity;
  let strongCount = 0;

  for (let y = marginY; y < height - marginY; y++) {
    const row = y * width;
    for (let x = marginX; x < width - marginX; x++) {
      if (edges[row + x] >= threshold) {
        strongCount++;
        const s = x + y;
        const d = x - y;
        if (s < minSum) {
          minSum = s;
          tl = { x, y };
        }
        if (d > maxDiff) {
          maxDiff = d;
          tr = { x, y };
        }
        if (s > maxSum) {
          maxSum = s;
          br = { x, y };
        }
        if (d < minDiff) {
          minDiff = d;
          bl = { x, y };
        }
      }
    }
  }

  if (strongCount < 40) {
    return { quad: FULL_FRAME_QUAD, confidence: 0.15 };
  }

  const candidate = orderQuadPoints([
    { x: Math.max(0.01, Math.min(0.99, tl.x / width)), y: Math.max(0.01, Math.min(0.99, tl.y / height)) },
    { x: Math.max(0.01, Math.min(0.99, tr.x / width)), y: Math.max(0.01, Math.min(0.99, tr.y / height)) },
    { x: Math.max(0.01, Math.min(0.99, br.x / width)), y: Math.max(0.01, Math.min(0.99, br.y / height)) },
    { x: Math.max(0.01, Math.min(0.99, bl.x / width)), y: Math.max(0.01, Math.min(0.99, bl.y / height)) },
  ]);

  const area = computeQuadArea(candidate);
  // Valid document should occupy at least 14% and at most 96% of frame
  if (area < 0.14 || area > 0.97) {
    return { quad: FULL_FRAME_QUAD, confidence: 0.2 };
  }

  const confidence = Math.min(0.98, 0.45 + Math.min(0.45, area * 0.7) + Math.min(0.1, strongCount / 4000));
  return { quad: candidate, confidence };
}

/**
 * Real capture quality analyzer: Laplacian variance for blur, mean luminance for low light,
 * and highlight clipping ratio for glare detection.
 */
export function assessCaptureQuality(
  gray: Uint8Array,
  width: number,
  height: number
): CaptureQualityMetrics {
  const total = width * height;
  if (width < 8 || height < 8 || gray.length < total) {
    return {
      sharpnessScore: 0,
      isBlurry: true,
      meanBrightness: 0,
      isLowLight: true,
      glareRatio: 0,
      hasGlare: false,
      verdict: 'low_light',
      message: 'Waiting for camera feed',
    };
  }

  let lumSum = 0;
  let glarePixels = 0;
  for (let i = 0; i < total; i++) {
    const v = gray[i];
    lumSum += v;
    if (v >= 251) glarePixels++;
  }
  const meanBrightness = lumSum / total;
  const glareRatio = glarePixels / total;

  // Compute Laplacian variance on inner grid
  const stride = Math.max(width, height) > 160 ? 2 : 1;
  let lapSum = 0;
  let lapSqSum = 0;
  let lapCount = 0;
  for (let y = 1; y < height - 1; y += stride) {
    const row = y * width;
    for (let x = 1; x < width - 1; x += stride) {
      const lap =
        gray[row - width + x] +
        gray[row + width + x] +
        gray[row + x - 1] +
        gray[row + x + 1] -
        4 * gray[row + x];
      lapSum += lap;
      lapSqSum += lap * lap;
      lapCount++;
    }
  }

  const lapMean = lapCount > 0 ? lapSum / lapCount : 0;
  const lapVariance = lapCount > 0 ? lapSqSum / lapCount - lapMean * lapMean : 0;
  const sharpnessScore = Math.max(0, Math.min(100, Math.round(Math.sqrt(Math.max(0, lapVariance)) * 2.1)));

  const isLowLight = meanBrightness < 58;
  const isBlurry = sharpnessScore < 18;
  const hasGlare = glareRatio > 0.22 && meanBrightness > 180;

  let verdict: CaptureQualityMetrics['verdict'] = 'ready';
  let message = 'Document aligned and sharp';

  if (isLowLight) {
    verdict = 'low_light';
    message = 'Low light detected — enable flash or move to brighter light';
  } else if (isBlurry) {
    verdict = 'blurry';
    message = 'Hold steady to sharpen focus';
  } else if (hasGlare) {
    verdict = 'glare';
    message = 'Glare detected — tilt slightly to reduce reflection';
  }

  return {
    sharpnessScore,
    isBlurry,
    meanBrightness: Math.round(meanBrightness),
    isLowLight,
    glareRatio: Number(glareRatio.toFixed(3)),
    hasGlare,
    verdict,
    message,
  };
}
