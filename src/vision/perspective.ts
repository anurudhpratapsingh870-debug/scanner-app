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
 * Returns the 4 straight mid-edge points [TM, RM, BM, LM] for a given 4-corner quad [TL, TR, BR, BL].
 */
export function getDefaultEdgeCurves(quad: QuadPoints): QuadPoints {
  return [
    { x: (quad[0].x + quad[1].x) * 0.5, y: (quad[0].y + quad[1].y) * 0.5 }, // Top Mid
    { x: (quad[1].x + quad[2].x) * 0.5, y: (quad[1].y + quad[2].y) * 0.5 }, // Right Mid
    { x: (quad[2].x + quad[3].x) * 0.5, y: (quad[2].y + quad[3].y) * 0.5 }, // Bottom Mid
    { x: (quad[3].x + quad[0].x) * 0.5, y: (quad[3].y + quad[0].y) * 0.5 }, // Left Mid
  ];
}

/**
 * Given edge endpoints P0, P1 and a point M that lies ON the quadratic Bezier curve at t = 0.5,
 * returns the exact quadratic Bezier control point C = 2*M - 0.5*(P0 + P1).
 */
export function computeBezierControlPoint(p0: Point, p1: Point, midOnCurve: Point): Point {
  return {
    x: 2 * midOnCurve.x - 0.5 * (p0.x + p1.x),
    y: 2 * midOnCurve.y - 0.5 * (p0.y + p1.y),
  };
}

/**
 * Evaluates a quadratic Bezier curve B(t) = (1-t)^2 P0 + 2(1-t)t C + t^2 P1.
 */
export function evalQuadBezier(p0: Point, control: Point, p1: Point, t: number): Point {
  const mt = 1 - t;
  const w0 = mt * mt;
  const w1 = 2 * mt * t;
  const w2 = t * t;
  return {
    x: w0 * p0.x + w1 * control.x + w2 * p1.x,
    y: w0 * p0.y + w1 * control.y + w2 * p1.y,
  };
}

/**
 * Checks whether edgeCurves deviate significantly from straight-line midpoints.
 */
export function hasCurvedEdges(quad: QuadPoints, edgeCurves?: QuadPoints): boolean {
  if (!edgeCurves) return false;
  const defaults = getDefaultEdgeCurves(quad);
  for (let i = 0; i < 4; i++) {
    if (dist(defaults[i], edgeCurves[i]) > 0.004) {
      return true;
    }
  }
  return false;
}

/**
 * Evaluates the bilinear Coons-Patch surface P(u, v) for (u, v) in [0, 1]^2
 * bounded by 4 quadratic Bezier edges (Top, Right, Bottom, Left).
 */
export function evaluateCoonsPatchPoint(
  u: number,
  v: number,
  quad: QuadPoints,
  edgeCurves?: QuadPoints
): Point {
  const curves = edgeCurves ?? getDefaultEdgeCurves(quad);
  const cTop = computeBezierControlPoint(quad[0], quad[1], curves[0]);
  const cRight = computeBezierControlPoint(quad[1], quad[2], curves[1]);
  const cBottom = computeBezierControlPoint(quad[3], quad[2], curves[2]);
  const cLeft = computeBezierControlPoint(quad[0], quad[3], curves[3]);

  const topPt = evalQuadBezier(quad[0], cTop, quad[1], u);
  const bottomPt = evalQuadBezier(quad[3], cBottom, quad[2], u);
  const leftPt = evalQuadBezier(quad[0], cLeft, quad[3], v);
  const rightPt = evalQuadBezier(quad[1], cRight, quad[2], v);

  const cornerX =
    (1 - u) * (1 - v) * quad[0].x +
    u * (1 - v) * quad[1].x +
    u * v * quad[2].x +
    (1 - u) * v * quad[3].x;
  const cornerY =
    (1 - u) * (1 - v) * quad[0].y +
    u * (1 - v) * quad[1].y +
    u * v * quad[2].y +
    (1 - u) * v * quad[3].y;

  return {
    x: (1 - v) * topPt.x + v * bottomPt.x + (1 - u) * leftPt.x + u * rightPt.x - cornerX,
    y: (1 - v) * topPt.y + v * bottomPt.y + (1 - u) * leftPt.y + u * rightPt.y - cornerY,
  };
}

/**
 * Builds a 16x16 Coons-Patch surface mesh (17x17 vertices = 256 cells) mapping
 * normalized target coordinates (u_i, v_j) to source coordinates.
 */
export function buildCoonsPatchMesh16x16(
  quad: QuadPoints,
  edgeCurves?: QuadPoints,
  divisions = 16
): Point[][] {
  const grid: Point[][] = [];
  for (let r = 0; r <= divisions; r++) {
    const v = r / divisions;
    const row: Point[] = [];
    for (let c = 0; c <= divisions; c++) {
      const u = c / divisions;
      row.push(evaluateCoonsPatchPoint(u, v, quad, edgeCurves));
    }
    grid.push(row);
  }
  return grid;
}

/**
 * Generates an SVG path string (`M ... Q ...`) for an 8-node curved document boundary
 * scaled by scaleX and scaleY (e.g. 100 for viewBox="0 0 100 100").
 */
export function buildCurvedQuadSvgPath(
  quad: QuadPoints,
  edgeCurves?: QuadPoints,
  scaleX = 100,
  scaleY = 100
): string {
  const curves = edgeCurves ?? getDefaultEdgeCurves(quad);
  const c0 = computeBezierControlPoint(quad[0], quad[1], curves[0]);
  const c1 = computeBezierControlPoint(quad[1], quad[2], curves[1]);
  const c2 = computeBezierControlPoint(quad[2], quad[3], curves[2]);
  const c3 = computeBezierControlPoint(quad[3], quad[0], curves[3]);

  const fmt = (p: Point) => `${(p.x * scaleX).toFixed(2)} ${(p.y * scaleY).toFixed(2)}`;
  return `M ${fmt(quad[0])} Q ${fmt(c0)} ${fmt(quad[1])} Q ${fmt(c1)} ${fmt(quad[2])} Q ${fmt(c2)} ${fmt(quad[3])} Q ${fmt(c3)} ${fmt(quad[0])} Z`;
}

/**
 * Real document boundary detector operating on a grayscale luminance buffer.
 * Uses Sobel gradient magnitude + adaptive percentile edge selection + extreme corner fitting
 * + normal-ray mid-edge contour snapping for curved book pages and curled receipts.
 */
export function detectDocumentQuadFromGrayscale(
  gray: Uint8Array,
  width: number,
  height: number
): { quad: QuadPoints; edgeCurves: QuadPoints; confidence: number; curveDeviation: number } {
  if (width < 16 || height < 16 || gray.length < width * height) {
    return {
      quad: FULL_FRAME_QUAD,
      edgeCurves: getDefaultEdgeCurves(FULL_FRAME_QUAD),
      confidence: 0,
      curveDeviation: 0,
    };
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
    return {
      quad: FULL_FRAME_QUAD,
      edgeCurves: getDefaultEdgeCurves(FULL_FRAME_QUAD),
      confidence: 0.1,
      curveDeviation: 0,
    };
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
    return {
      quad: FULL_FRAME_QUAD,
      edgeCurves: getDefaultEdgeCurves(FULL_FRAME_QUAD),
      confidence: 0.15,
      curveDeviation: 0,
    };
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
    return {
      quad: FULL_FRAME_QUAD,
      edgeCurves: getDefaultEdgeCurves(FULL_FRAME_QUAD),
      confidence: 0.2,
      curveDeviation: 0,
    };
  }

  // 3. Snap the 4 mid-edge control nodes along each edge normal (+/- 28px scaled) to curved paper contours
  const defaultMidpoints = getDefaultEdgeCurves(candidate);
  const snappedMidpoints: Point[] = [];
  const maxSnapPx = Math.max(6, Math.round(Math.min(width, height) * 0.085)); // ~28px on 320px analysis buffer
  let totalDeviation = 0;

  for (let e = 0; e < 4; e++) {
    const pA = candidate[e];
    const pB = candidate[(e + 1) % 4];
    const mid = defaultMidpoints[e];
    const midPxX = mid.x * width;
    const midPxY = mid.y * height;

    const dx = (pB.x - pA.x) * width;
    const dy = (pB.y - pA.y) * height;
    const len = Math.hypot(dx, dy);
    if (len < 12) {
      snappedMidpoints.push(mid);
      continue;
    }

    // Unit normal perpendicular to edge
    const nx = -dy / len;
    const ny = dx / len;
    // Unit tangent along edge (for averaging a 5-pixel band around midpoint)
    const tx = dx / len;
    const ty = dy / len;

    let bestOffset = 0;
    let bestScore = 0;
    const baseSampleX = Math.max(marginX, Math.min(width - marginX - 1, Math.round(midPxX)));
    const baseSampleY = Math.max(marginY, Math.min(height - marginY - 1, Math.round(midPxY)));
    const baseMag = edges[baseSampleY * width + baseSampleX];

    for (let offset = -maxSnapPx; offset <= maxSnapPx; offset++) {
      let bandSum = 0;
      for (let tStep = -2; tStep <= 2; tStep++) {
        const sx = Math.round(midPxX + nx * offset + tx * tStep * 2);
        const sy = Math.round(midPxY + ny * offset + ty * tStep * 2);
        if (sx >= marginX && sx < width - marginX && sy >= marginY && sy < height - marginY) {
          bandSum += edges[sy * width + sx];
        }
      }
      // Gentle distance regularization so flat edges stay straight unless curved contour is genuinely stronger
      const distancePenalty = 1 - Math.abs(offset) / (maxSnapPx * 3.2);
      const score = (bandSum / 5) * distancePenalty;
      if (score > bestScore) {
        bestScore = score;
        bestOffset = offset;
      }
    }

    if (bestScore >= threshold * 0.85 && bestScore > baseMag * 1.15 && Math.abs(bestOffset) >= 2) {
      const snappedX = Math.max(0.01, Math.min(0.99, (midPxX + nx * bestOffset) / width));
      const snappedY = Math.max(0.01, Math.min(0.99, (midPxY + ny * bestOffset) / height));
      const pt = { x: snappedX, y: snappedY };
      totalDeviation += dist(mid, pt);
      snappedMidpoints.push(pt);
    } else {
      snappedMidpoints.push(mid);
    }
  }

  const edgeCurves = snappedMidpoints as QuadPoints;
  const confidence = Math.min(0.98, 0.45 + Math.min(0.45, area * 0.7) + Math.min(0.1, strongCount / 4000));
  return {
    quad: candidate,
    edgeCurves,
    confidence,
    curveDeviation: Number((totalDeviation / 4).toFixed(4)),
  };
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
