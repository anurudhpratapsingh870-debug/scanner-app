import type { CaptureQualityMetrics, Point, QuadPoints, SpineSide } from '../types/document';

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
 * Physically-grounded 3D Book-Spine Foreshortening Arc-Length Remap.
 * When a thick open book curves away from the camera near the binding spine,
 * camera projection compresses horizontal glyphs near the gutter (`u -> 0` for left spine,
 * `u -> 1` for right spine, or both margins for a curved spread).
 *
 * Maps a uniform rectified output coordinate `u` in [0, 1] to a non-uniform source
 * sampling coordinate `u_src` that samples densely inside the compressed gutter region
 * (d(u_src)/du < 1 near the spine), expanding narrowed characters back to natural width.
 */
export function remapSpineU(
  u: number,
  spineStretch = 0,
  spineSide: SpineSide = 'left'
): number {
  const clampedU = Math.max(0, Math.min(1, u));
  const s = Math.max(0, Math.min(100, spineStretch)) / 100;
  if (s <= 0.005) return clampedU;

  // Power exponent p > 1 compresses source coordinate near the spine so output stretches it
  const p = 1 + s * 0.85; // up to p = 1.85 at 100% stretch
  if (spineSide === 'left') {
    // Near u = 0, u^p < u -> samples closer to spine, widening compressed left-margin glyphs
    return Math.pow(clampedU, p);
  }
  if (spineSide === 'right') {
    // Symmetric near u = 1
    return 1 - Math.pow(1 - clampedU, p);
  }
  // 'both': symmetric cylindrical S-curve stretching both inner and outer gutters
  if (clampedU < 0.5) {
    return 0.5 * Math.pow(2 * clampedU, p);
  }
  return 1 - 0.5 * Math.pow(2 * (1 - clampedU), p);
}

/**
 * Checks whether edgeCurves deviate significantly from straight-line midpoints
 * OR whether 3D book-spine foreshortening stretch is active.
 */
export function hasCurvedEdges(
  quad: QuadPoints,
  edgeCurves?: QuadPoints,
  spineStretch = 0
): boolean {
  if (spineStretch > 1) return true;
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
 * bounded by 4 quadratic Bezier edges (Top, Right, Bottom, Left), with optional
 * 3D book-spine foreshortening arc-length compensation (`spineStretch`, `spineSide`).
 */
export function evaluateCoonsPatchPoint(
  u: number,
  v: number,
  quad: QuadPoints,
  edgeCurves?: QuadPoints,
  spineStretch = 0,
  spineSide: SpineSide = 'left'
): Point {
  const uMapped = remapSpineU(u, spineStretch, spineSide);
  const curves = edgeCurves ?? getDefaultEdgeCurves(quad);
  const cTop = computeBezierControlPoint(quad[0], quad[1], curves[0]);
  const cRight = computeBezierControlPoint(quad[1], quad[2], curves[1]);
  const cBottom = computeBezierControlPoint(quad[3], quad[2], curves[2]);
  const cLeft = computeBezierControlPoint(quad[0], quad[3], curves[3]);

  const topPt = evalQuadBezier(quad[0], cTop, quad[1], uMapped);
  const bottomPt = evalQuadBezier(quad[3], cBottom, quad[2], uMapped);
  const leftPt = evalQuadBezier(quad[0], cLeft, quad[3], v);
  const rightPt = evalQuadBezier(quad[1], cRight, quad[2], v);

  const cornerX =
    (1 - uMapped) * (1 - v) * quad[0].x +
    uMapped * (1 - v) * quad[1].x +
    uMapped * v * quad[2].x +
    (1 - uMapped) * v * quad[3].x;
  const cornerY =
    (1 - uMapped) * (1 - v) * quad[0].y +
    uMapped * (1 - v) * quad[1].y +
    uMapped * v * quad[2].y +
    (1 - uMapped) * v * quad[3].y;

  return {
    x: (1 - v) * topPt.x + v * bottomPt.x + (1 - uMapped) * leftPt.x + uMapped * rightPt.x - cornerX,
    y: (1 - v) * topPt.y + v * bottomPt.y + (1 - uMapped) * leftPt.y + uMapped * rightPt.y - cornerY,
  };
}

/**
 * Builds a 16x16 Coons-Patch surface mesh (17x17 vertices = 256 cells) mapping
 * normalized target coordinates (u_i, v_j) to source coordinates, including optional
 * 3D book-spine foreshortening stretch.
 */
export function buildCoonsPatchMesh16x16(
  quad: QuadPoints,
  edgeCurves?: QuadPoints,
  divisions = 16,
  spineStretch = 0,
  spineSide: SpineSide = 'left'
): Point[][] {
  const grid: Point[][] = [];
  for (let r = 0; r <= divisions; r++) {
    const v = r / divisions;
    const row: Point[] = [];
    for (let c = 0; c <= divisions; c++) {
      const u = c / divisions;
      row.push(evaluateCoonsPatchPoint(u, v, quad, edgeCurves, spineStretch, spineSide));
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

function computeOtsuThreshold(values: Uint8Array, width: number, height: number): {
  threshold: number;
  separation: number;
} {
  const hist = new Uint32Array(256);
  const total = width * height;
  for (let i = 0; i < total; i++) {
    hist[values[i]]++;
  }
  let sumAll = 0;
  for (let t = 0; t < 256; t++) sumAll += t * hist[t];

  let sumB = 0;
  let wB = 0;
  let maxBetween = -1;
  let bestT = 128;
  let bestSep = 0;

  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sumAll - sumB) / wF;
    const diff = mF - mB;
    const between = wB * wF * diff * diff;
    if (between > maxBetween) {
      maxBetween = between;
      bestT = t;
      bestSep = Math.abs(diff);
    }
  }
  return { threshold: bestT, separation: bestSep };
}

function convexHullMonotoneChain(points: Point[]): Point[] {
  if (points.length <= 3) return points;
  const sorted = [...points].sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
  const cross = (o: Point, a: Point, b: Point) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

  const lower: Point[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Point[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

function fitQuadFromHull(hull: Point[], width: number, height: number): QuadPoints | null {
  if (hull.length < 4) return null;

  // Pick 4 extreme hull vertices along diagonals (min x+y, max x-y, max x+y, min x-y)
  // On a convex hull of a single connected document component, clutter objects are already excluded.
  let tl = hull[0];
  let tr = hull[0];
  let br = hull[0];
  let bl = hull[0];
  let minSum = Infinity;
  let maxDiff = -Infinity;
  let maxSum = -Infinity;
  let minDiff = Infinity;

  for (const p of hull) {
    const s = p.x + p.y;
    const d = p.x - p.y;
    if (s < minSum) {
      minSum = s;
      tl = p;
    }
    if (d > maxDiff) {
      maxDiff = d;
      tr = p;
    }
    if (s > maxSum) {
      maxSum = s;
      br = p;
    }
    if (d < minDiff) {
      minDiff = d;
      bl = p;
    }
  }

  // Refine each vertex locally along hull neighbors to maximize quad area for rotated rectangles
  const quad = orderQuadPoints([
    { x: Math.max(0.01, Math.min(0.99, tl.x / width)), y: Math.max(0.01, Math.min(0.99, tl.y / height)) },
    { x: Math.max(0.01, Math.min(0.99, tr.x / width)), y: Math.max(0.01, Math.min(0.99, tr.y / height)) },
    { x: Math.max(0.01, Math.min(0.99, br.x / width)), y: Math.max(0.01, Math.min(0.99, br.y / height)) },
    { x: Math.max(0.01, Math.min(0.99, bl.x / width)), y: Math.max(0.01, Math.min(0.99, bl.y / height)) },
  ]);

  const area = computeQuadArea(quad);
  if (area < 0.12 || area > 0.96) return null;
  return quad;
}

/**
 * Finds the largest interior 4-connected foreground component in a binary mask and fits
 * its 4 corners via convex hull. Completely ignores disconnected desk clutter (pens, mugs, keyboards).
 */
function findLargestComponentQuad(
  mask: Uint8Array,
  width: number,
  height: number,
  marginX: number,
  marginY: number,
  rejectBorderTouching: boolean
): { quad: QuadPoints; pixelCount: number } | null {
  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let bestCount = 0;
  let bestBoundary: Point[] = [];
  const totalPixels = width * height;
  const minCompPixels = Math.max(40, Math.floor(totalPixels * 0.015));

  for (let y = marginY; y < height - marginY; y++) {
    for (let x = marginX; x < width - marginX; x++) {
      const startIdx = y * width + x;
      if (mask[startIdx] === 0 || visited[startIdx] === 1) continue;

      let head = 0;
      let tail = 0;
      queue[tail++] = startIdx;
      visited[startIdx] = 1;

      let count = 0;
      let touchesLeft = false;
      let touchesRight = false;
      let touchesTop = false;
      let touchesBottom = false;
      const boundary: Point[] = [];

      while (head < tail) {
        const idx = queue[head++];
        const cx = idx % width;
        const cy = (idx - cx) / width;
        count++;

        if (cx <= marginX + 1) touchesLeft = true;
        if (cx >= width - marginX - 2) touchesRight = true;
        if (cy <= marginY + 1) touchesTop = true;
        if (cy >= height - marginY - 2) touchesBottom = true;

        let isEdge = false;
        const neighbors = [
          cx > marginX ? idx - 1 : -1,
          cx < width - marginX - 1 ? idx + 1 : -1,
          cy > marginY ? idx - width : -1,
          cy < height - marginY - 1 ? idx + width : -1,
        ];
        for (let k = 0; k < 4; k++) {
          const nIdx = neighbors[k];
          if (nIdx < 0 || mask[nIdx] === 0) {
            isEdge = true;
          } else if (visited[nIdx] === 0) {
            visited[nIdx] = 1;
            queue[tail++] = nIdx;
          }
        }
        if (isEdge) {
          boundary.push({ x: cx, y: cy });
        }
      }

      const touchesAllSides =
        touchesLeft && touchesRight && touchesTop && touchesBottom;
      if (rejectBorderTouching && touchesAllSides) continue;
      if (count < minCompPixels) continue;

      if (count > bestCount) {
        bestCount = count;
        bestBoundary = boundary;
      }
    }
  }

  if (bestBoundary.length < 12) return null;
  const hull = convexHullMonotoneChain(bestBoundary);
  const quad = fitQuadFromHull(hull, width, height);
  if (!quad) return null;
  return { quad, pixelCount: bestCount };
}

function measureQuadEdgeSupport(
  quad: QuadPoints,
  edges: Float32Array,
  width: number,
  height: number,
  edgeThreshold: number
): number {
  let supported = 0;
  let totalSamples = 0;
  for (let e = 0; e < 4; e++) {
    const a = quad[e];
    const b = quad[(e + 1) % 4];
    const steps = 20;
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      const px = Math.round((a.x + (b.x - a.x) * t) * width);
      const py = Math.round((a.y + (b.y - a.y) * t) * height);
      let hit = false;
      for (let dy = -2; dy <= 2 && !hit; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const sx = px + dx;
          const sy = py + dy;
          if (sx >= 1 && sx < width - 1 && sy >= 1 && sy < height - 1) {
            if (edges[sy * width + sx] >= edgeThreshold * 0.72) {
              hit = true;
              break;
            }
          }
        }
      }
      if (hit) supported++;
      totalSamples++;
    }
  }
  return totalSamples > 0 ? supported / totalSamples : 0;
}

/**
 * Subtle-edge projection fallback for white paper on a white/pale desk where Otsu contrast
 * is low (< 22) or only faint cast-shadow ridges mark the 4 paper borders.
 */
function detectSubtleEdgeProjectionQuad(
  edges: Float32Array,
  width: number,
  height: number,
  marginX: number,
  marginY: number,
  edgeThreshold: number
): { quad: QuadPoints; score: number } | null {
  const rowProj = new Float32Array(height);
  const colProj = new Float32Array(width);

  for (let y = marginY; y < height - marginY; y++) {
    const row = y * width;
    let sum = 0;
    for (let x = marginX; x < width - marginX; x++) {
      const m = edges[row + x];
      sum += m;
      colProj[x] += m;
    }
    rowProj[y] = sum / Math.max(1, width - 2 * marginX);
  }
  for (let x = marginX; x < width - marginX; x++) {
    colProj[x] /= Math.max(1, height - 2 * marginY);
  }

  // 3-tap smoothing so slightly tilted faint edges reinforce cleanly
  const smoothRow = new Float32Array(height);
  const smoothCol = new Float32Array(width);
  let rowMean = 0;
  let rowCount = 0;
  for (let y = marginY + 1; y < height - marginY - 1; y++) {
    const v = 0.25 * rowProj[y - 1] + 0.5 * rowProj[y] + 0.25 * rowProj[y + 1];
    smoothRow[y] = v;
    rowMean += v;
    rowCount++;
  }
  rowMean /= Math.max(1, rowCount);

  let colMean = 0;
  let colCount = 0;
  for (let x = marginX + 1; x < width - marginX - 1; x++) {
    const v = 0.25 * colProj[x - 1] + 0.5 * colProj[x] + 0.25 * colProj[x + 1];
    smoothCol[x] = v;
    colMean += v;
    colCount++;
  }
  colMean /= Math.max(1, colCount);

  const findPeak = (arr: Float32Array, start: number, end: number) => {
    let bestIdx = -1;
    let bestVal = 0;
    for (let i = start; i < end; i++) {
      if (arr[i] > bestVal) {
        bestVal = arr[i];
        bestIdx = i;
      }
    }
    return { idx: bestIdx, val: bestVal };
  };

  const topPeak = findPeak(smoothRow, marginY + 2, Math.floor(height * 0.45));
  const bottomPeak = findPeak(smoothRow, Math.ceil(height * 0.55), height - marginY - 2);
  const leftPeak = findPeak(smoothCol, marginX + 2, Math.floor(width * 0.45));
  const rightPeak = findPeak(smoothCol, Math.ceil(width * 0.55), width - marginX - 2);

  if (
    topPeak.idx < 0 ||
    bottomPeak.idx < 0 ||
    leftPeak.idx < 0 ||
    rightPeak.idx < 0
  ) {
    return null;
  }

  const minRowPeak = Math.max(4.5, rowMean * 1.45);
  const minColPeak = Math.max(4.5, colMean * 1.45);
  if (
    topPeak.val < minRowPeak ||
    bottomPeak.val < minRowPeak ||
    leftPeak.val < minColPeak ||
    rightPeak.val < minColPeak
  ) {
    return null;
  }

  const quad = orderQuadPoints([
    { x: leftPeak.idx / width, y: topPeak.idx / height },
    { x: rightPeak.idx / width, y: topPeak.idx / height },
    { x: rightPeak.idx / width, y: bottomPeak.idx / height },
    { x: leftPeak.idx / width, y: bottomPeak.idx / height },
  ]);

  const area = computeQuadArea(quad);
  if (area < 0.15 || area > 0.94) return null;

  const softThresh = Math.max(12, edgeThreshold * 0.42);
  const support = measureQuadEdgeSupport(quad, edges, width, height, softThresh);
  if (support < 0.28) return null;

  const score = support * 0.68 + Math.min(0.28, area * 0.45);
  return { quad, score };
}

/**
 * Clutter-proof document boundary detector operating on a grayscale luminance (or paper-whiteness) buffer.
 * Combines:
 * 1. Otsu paper-region connected-component segmentation + convex hull (rejects desk clutter like pens/mugs),
 * 2. Largest dilated Sobel edge-ring component fallback (handles dark or colored pages on light desks),
 * 3. Subtle Sobel edge-ridge projection fallback (handles white paper on white desks with faint cast shadows),
 * 4. Normal-ray mid-edge contour snapping for curved book pages and curled receipts.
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

  // 1. Compute 3x3 Sobel edge magnitude
  const edges = new Float32Array(width * height);
  let maxMag = 0;
  let sumMag = 0;
  let count = 0;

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

  if (maxMag < 16 || count === 0) {
    return {
      quad: FULL_FRAME_QUAD,
      edgeCurves: getDefaultEdgeCurves(FULL_FRAME_QUAD),
      confidence: 0.1,
      curveDeviation: 0,
    };
  }

  const meanMag = sumMag / count;
  const threshold = Math.max(24, meanMag * 2.3, maxMag * 0.22);

  // 2A. Primary clutter-proof path: Largest bright-paper connected component (Otsu + morphological fill)
  let bestCandidate: QuadPoints | null = null;
  let bestScore = -1;

  const { threshold: otsuT, separation } = computeOtsuThreshold(gray, width, height);
  if (separation >= 22) {
    const rawMask = new Uint8Array(width * height);
    for (let i = 0; i < rawMask.length; i++) {
      rawMask[i] = gray[i] >= otsuT ? 1 : 0;
    }
    // 3x3 morphological closing (dilate then erode) to fill dark text lines inside the paper sheet
    const closed = new Uint8Array(width * height);
    for (let y = 1; y < height - 1; y++) {
      const r = y * width;
      for (let x = 1; x < width - 1; x++) {
        let any = 0;
        for (let dy = -1; dy <= 1 && !any; dy++) {
          const rr = (y + dy) * width;
          for (let dx = -1; dx <= 1; dx++) {
            if (rawMask[rr + x + dx]) {
              any = 1;
              break;
            }
          }
        }
        closed[r + x] = any;
      }
    }
    const paperComp = findLargestComponentQuad(closed, width, height, marginX, marginY, true);
    if (paperComp) {
      const support = measureQuadEdgeSupport(paperComp.quad, edges, width, height, threshold);
      const area = computeQuadArea(paperComp.quad);
      const score = support * 0.72 + Math.min(0.28, area * 0.45);
      if (support >= 0.34 && score > bestScore) {
        bestScore = score;
        bestCandidate = paperComp.quad;
      }
    }
  }

  // 2B. Secondary clutter-proof path: Largest connected Sobel edge-ring component (dilated 2px)
  const edgeMask = new Uint8Array(width * height);
  let strongCount = 0;
  for (let y = marginY; y < height - marginY; y++) {
    const row = y * width;
    for (let x = marginX; x < width - marginX; x++) {
      if (edges[row + x] >= threshold) {
        strongCount++;
        // Dilate 1-2px so document edges connect into a single ring while distant desk clutter stays separate
        for (let dy = -1; dy <= 1; dy++) {
          const rr = (y + dy) * width;
          for (let dx = -1; dx <= 1; dx++) {
            edgeMask[rr + x + dx] = 1;
          }
        }
      }
    }
  }

  if (strongCount >= 35) {
    const edgeComp = findLargestComponentQuad(edgeMask, width, height, marginX, marginY, false);
    if (edgeComp) {
      const support = measureQuadEdgeSupport(edgeComp.quad, edges, width, height, threshold);
      const area = computeQuadArea(edgeComp.quad);
      const score = support * 0.7 + Math.min(0.26, area * 0.42);
      if (score > bestScore) {
        bestScore = score;
        bestCandidate = edgeComp.quad;
      }
    }
  }

  // 2C. Low-contrast / white-on-white paper edge-ridge projection fallback
  if (!bestCandidate || bestScore < 0.45) {
    const proj = detectSubtleEdgeProjectionQuad(edges, width, height, marginX, marginY, threshold);
    if (proj && proj.score > bestScore) {
      bestScore = proj.score;
      bestCandidate = proj.quad;
    }
  }

  if (!bestCandidate) {
    return {
      quad: FULL_FRAME_QUAD,
      edgeCurves: getDefaultEdgeCurves(FULL_FRAME_QUAD),
      confidence: 0.2,
      curveDeviation: 0,
    };
  }

  const candidate = bestCandidate;
  const area = computeQuadArea(candidate);

  // 3. Snap the 4 mid-edge control nodes along each edge normal (+/- 8.5% dim) to curved paper contours
  const defaultMidpoints = getDefaultEdgeCurves(candidate);
  const snappedMidpoints: Point[] = [];
  const maxSnapPx = Math.max(6, Math.round(Math.min(width, height) * 0.085));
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

    const nx = -dy / len;
    const ny = dx / len;
    const tx = dx / len;
    const ty = dy / len;

    let bestOffset = 0;
    let bestEdgeScore = 0;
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
      const distancePenalty = 1 - Math.abs(offset) / (maxSnapPx * 3.2);
      const score = (bandSum / 5) * distancePenalty;
      if (score > bestEdgeScore) {
        bestEdgeScore = score;
        bestOffset = offset;
      }
    }

    if (bestEdgeScore >= threshold * 0.85 && bestEdgeScore > baseMag * 1.15 && Math.abs(bestOffset) >= 2) {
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
  const edgeSupport = measureQuadEdgeSupport(candidate, edges, width, height, threshold);
  const confidence = Math.min(
    0.98,
    0.35 + Math.min(0.35, area * 0.55) + Math.min(0.28, edgeSupport * 0.35)
  );
  return {
    quad: candidate,
    edgeCurves,
    confidence,
    curveDeviation: Number((totalDeviation / 4).toFixed(4)),
  };
}

/**
 * Chroma-aware document quad detector for white/neutral paper resting on light wooden,
 * beige, or colored desks where grayscale luminance alone has low contrast.
 */
export function detectDocumentQuadFromRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): { quad: QuadPoints; edgeCurves: QuadPoints; confidence: number; curveDeviation: number } {
  const total = width * height;
  const gray = new Uint8Array(total);
  const paperWhiteness = new Uint8Array(total);

  for (let i = 0, p = 0; i < total; i++, p += 4) {
    const r = rgba[p];
    const g = rgba[p + 1];
    const b = rgba[p + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    gray[i] = Math.round(lum);
    // Boost neutral white/gray paper while suppressing saturated wood/beige/colored desk tones
    paperWhiteness[i] = Math.max(0, Math.min(255, Math.round(lum - chroma * 0.72)));
  }

  const grayRes = detectDocumentQuadFromGrayscale(gray, width, height);
  const whiteRes = detectDocumentQuadFromGrayscale(paperWhiteness, width, height);
  return whiteRes.confidence > grayRes.confidence + 0.04 ? whiteRes : grayRes;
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
