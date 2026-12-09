import {
  DEFAULT_ADJUSTMENTS,
  type FilterPreset,
  type Point,
  type QuadPoints,
  type ScanPage,
} from '../types/document';
import { getDefaultEdgeCurves, orderQuadPoints } from './perspective';
import { loadImageElement, processPageNonDestructive } from './imageProcessor';

export interface DetectedReceiptRegion {
  id: string;
  index: number;
  quad: QuadPoints; // normalized 0..1 [TL, TR, BR, BL]
  areaRatio: number;
  angleDeg: number;
  confidence: number;
}

/**
 * Pure typed-array Multi-Receipt Auto-Split detector.
 * Segments 2..8 individual paper receipts laid on a table in a single photo using:
 *  1. Border-sampled desk background model (luminance + color distance),
 *  2. Morphological opening (erosion + dilation) to sever accidental shadow bridges,
 *  3. 4-connected component labeling with area & aspect-ratio filtering,
 *  4. PCA Oriented Bounding Box (OBB) quad fitting for each tilted receipt.
 */
export function detectMultipleReceiptsFromRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): DetectedReceiptRegion[] {
  if (width < 40 || height < 40) return [];

  // Downsample to <= 260px longest edge for fast (<25ms) multi-object segmentation
  const scale = Math.min(1, 260 / Math.max(width, height));
  const sw = Math.max(40, Math.round(width * scale));
  const sh = Math.max(40, Math.round(height * scale));
  const total = sw * sh;

  const rBuf = new Uint8Array(total);
  const gBuf = new Uint8Array(total);
  const bBuf = new Uint8Array(total);
  const lumBuf = new Uint8Array(total);

  for (let y = 0; y < sh; y++) {
    const sy = Math.min(height - 1, Math.floor(y / scale));
    const row = y * sw;
    for (let x = 0; x < sw; x++) {
      const sx = Math.min(width - 1, Math.floor(x / scale));
      const p = (sy * width + sx) * 4;
      const r = rgba[p];
      const g = rgba[p + 1];
      const b = rgba[p + 2];
      rBuf[row + x] = r;
      gBuf[row + x] = g;
      bBuf[row + x] = b;
      lumBuf[row + x] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    }
  }

  // Estimate table/background model from outer 4px border perimeter
  const borderR: number[] = [];
  const borderG: number[] = [];
  const borderB: number[] = [];
  const borderLum: number[] = [];
  const rim = Math.max(2, Math.floor(Math.min(sw, sh) * 0.025));

  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      if (x < rim || x >= sw - rim || y < rim || y >= sh - rim) {
        const idx = y * sw + x;
        borderR.push(rBuf[idx]);
        borderG.push(gBuf[idx]);
        borderB.push(bBuf[idx]);
        borderLum.push(lumBuf[idx]);
      }
    }
  }
  borderR.sort((a, b) => a - b);
  borderG.sort((a, b) => a - b);
  borderB.sort((a, b) => a - b);
  borderLum.sort((a, b) => a - b);

  const mid = borderLum.length >> 1;
  const bgR = borderR[mid] ?? 65;
  const bgG = borderG[mid] ?? 60;
  const bgB = borderB[mid] ?? 55;
  const bgLum = borderLum[mid] ?? 60;

  // Build paper foreground mask: brighter than desk background OR distinct paper-like low-chroma contrast
  const rawMask = new Uint8Array(total);
  const lumDeltaThresh = bgLum >= 165 ? 12 : bgLum < 140 ? 28 : 20;
  for (let i = 0; i < total; i++) {
    const r = rBuf[i];
    const g = gBuf[i];
    const b = bBuf[i];
    const lum = lumBuf[i];
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    const colorDist = Math.abs(r - bgR) + Math.abs(g - bgG) + Math.abs(b - bgB);
    const isBrighterPaper = lum > bgLum + lumDeltaThresh && chroma < 62;
    const isDistinctPaper = lum > 148 && chroma < 48 && colorDist > (bgLum >= 165 ? 32 : 75);
    if (isBrighterPaper || isDistinctPaper) {
      rawMask[i] = 1;
    }
  }

  // Edge-gap valley erosion: sever thin shadow/edge bridges between closely placed receipts
  // using a lightweight 3x3 Sobel gradient on lumBuf so touching cast shadows split cleanly
  for (let y = 1; y < sh - 1; y++) {
    const rUp = (y - 1) * sw;
    const rMid = y * sw;
    const rDn = (y + 1) * sw;
    for (let x = 1; x < sw - 1; x++) {
      const idx = rMid + x;
      if (!rawMask[idx]) continue;
      const gx =
        -lumBuf[rUp + x - 1] +
        lumBuf[rUp + x + 1] -
        2 * lumBuf[rMid + x - 1] +
        2 * lumBuf[rMid + x + 1] -
        lumBuf[rDn + x - 1] +
        lumBuf[rDn + x + 1];
      const gy =
        -lumBuf[rUp + x - 1] -
        2 * lumBuf[rUp + x] -
        lumBuf[rUp + x + 1] +
        lumBuf[rDn + x - 1] +
        2 * lumBuf[rDn + x] +
        lumBuf[rDn + x + 1];
      const mag = Math.hypot(gx, gy);
      const localMax = Math.max(
        lumBuf[rMid + x - 1],
        lumBuf[rMid + x + 1],
        lumBuf[rUp + x],
        lumBuf[rDn + x]
      );
      if (mag >= 46 && lumBuf[idx] < localMax - 14 && lumBuf[idx] < bgLum + lumDeltaThresh + 26) {
        rawMask[idx] = 0;
      }
    }
  }

  // Morphological opening (3x3 erode then 3x3 dilate) to break thin shadow/edge bridges between nearby receipts
  const eroded = new Uint8Array(total);
  for (let y = 1; y < sh - 1; y++) {
    const row = y * sw;
    for (let x = 1; x < sw - 1; x++) {
      const idx = row + x;
      if (
        rawMask[idx] &&
        rawMask[idx - 1] &&
        rawMask[idx + 1] &&
        rawMask[idx - sw] &&
        rawMask[idx + sw] &&
        rawMask[idx - sw - 1] &&
        rawMask[idx - sw + 1] &&
        rawMask[idx + sw - 1] &&
        rawMask[idx + sw + 1]
      ) {
        eroded[idx] = 1;
      }
    }
  }

  const mask = new Uint8Array(total);
  for (let y = 1; y < sh - 1; y++) {
    const row = y * sw;
    for (let x = 1; x < sw - 1; x++) {
      if (!eroded[row + x]) continue;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          mask[(y + dy) * sw + (x + dx)] = 1;
        }
      }
    }
  }

  // 4-connected component labeling
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  const minArea = Math.max(80, Math.floor(total * 0.015));
  const maxArea = Math.floor(total * 0.72);

  interface RawComponent {
    xs: number[];
    ys: number[];
    centroidX: number;
    centroidY: number;
    areaRatio: number;
  }
  const components: RawComponent[] = [];

  for (let i = 0; i < total; i++) {
    if (!mask[i] || visited[i]) continue;
    let qHead = 0;
    let qTail = 0;
    visited[i] = 1;
    queue[qTail++] = i;

    const xs: number[] = [];
    const ys: number[] = [];
    let sumX = 0;
    let sumY = 0;

    while (qHead < qTail) {
      const idx = queue[qHead++];
      const x = idx % sw;
      const y = (idx - x) / sw;
      xs.push(x);
      ys.push(y);
      sumX += x;
      sumY += y;

      if (x > 0 && mask[idx - 1] && !visited[idx - 1]) {
        visited[idx - 1] = 1;
        queue[qTail++] = idx - 1;
      }
      if (x + 1 < sw && mask[idx + 1] && !visited[idx + 1]) {
        visited[idx + 1] = 1;
        queue[qTail++] = idx + 1;
      }
      if (y > 0 && mask[idx - sw] && !visited[idx - sw]) {
        visited[idx - sw] = 1;
        queue[qTail++] = idx - sw;
      }
      if (y + 1 < sh && mask[idx + sw] && !visited[idx + sw]) {
        visited[idx + sw] = 1;
        queue[qTail++] = idx + sw;
      }
    }

    if (xs.length >= minArea && xs.length <= maxArea) {
      components.push({
        xs,
        ys,
        centroidX: sumX / xs.length,
        centroidY: sumY / xs.length,
        areaRatio: xs.length / total,
      });
    }
  }

  // Fit PCA Oriented Bounding Box (OBB) to each receipt component
  const detected: DetectedReceiptRegion[] = [];
  for (const comp of components) {
    const n = comp.xs.length;
    const mx = comp.centroidX;
    const my = comp.centroidY;

    let cxx = 0;
    let cyy = 0;
    let cxy = 0;
    for (let k = 0; k < n; k++) {
      const dx = comp.xs[k] - mx;
      const dy = comp.ys[k] - my;
      cxx += dx * dx;
      cyy += dy * dy;
      cxy += dx * dy;
    }
    cxx /= n;
    cyy /= n;
    cxy /= n;

    // Principal axis orientation angle via 2x2 symmetric covariance matrix
    const theta = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);

    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (let k = 0; k < n; k++) {
      const dx = comp.xs[k] - mx;
      const dy = comp.ys[k] - my;
      const u = dx * cosT + dy * sinT;
      const v = -dx * sinT + dy * cosT;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }

    const boxW = Math.max(4, maxU - minU);
    const boxH = Math.max(4, maxV - minV);
    const fillFactor = n / (boxW * boxH);
    // Reject extremely sparse non-rectangular clutter (< 0.45 rectangular fill)
    if (fillFactor < 0.45) continue;

    // Pad slightly by 1.5% so receipt borders never clip text
    const padU = Math.max(1.5, boxW * 0.015);
    const padV = Math.max(1.5, boxH * 0.015);
    const u0 = minU - padU;
    const u1 = maxU + padU;
    const v0 = minV - padV;
    const v1 = maxV + padV;

    const toNormPt = (u: number, v: number): Point => ({
      x: Math.max(0.005, Math.min(0.995, (mx + u * cosT - v * sinT) / (sw - 1))),
      y: Math.max(0.005, Math.min(0.995, (my + u * sinT + v * cosT) / (sh - 1))),
    });

    const corners = orderQuadPoints([
      toNormPt(u0, v0),
      toNormPt(u1, v0),
      toNormPt(u1, v1),
      toNormPt(u0, v1),
    ]);

    const angleDeg = Math.round(((theta * 180) / Math.PI) * 10) / 10;
    const confidence = Math.max(0.55, Math.min(0.98, 0.55 + (fillFactor - 0.45) * 0.85));

    detected.push({
      id: `receipt-region-${detected.length + 1}`,
      index: detected.length + 1,
      quad: corners,
      areaRatio: comp.areaRatio,
      angleDeg,
      confidence,
    });
  }

  // Sort detected receipts cleanly in reading order (rows top-to-bottom, columns left-to-right)
  detected.sort((a, b) => {
    const ay = (a.quad[0].y + a.quad[2].y) * 0.5;
    const by = (b.quad[0].y + b.quad[2].y) * 0.5;
    if (Math.abs(ay - by) > 0.24) return ay - by;
    const ax = (a.quad[0].x + a.quad[2].x) * 0.5;
    const bx = (b.quad[0].x + b.quad[2].x) * 0.5;
    return ax - bx;
  });

  return detected.slice(0, 8).map((r, i) => ({
    ...r,
    id: `receipt-region-${i + 1}`,
    index: i + 1,
  }));
}

/**
 * Browser helper: detects receipts in a photo Data URL and returns their quads.
 */
export async function detectReceiptsInDataUrl(dataUrl: string): Promise<DetectedReceiptRegion[]> {
  const img = await loadImageElement(dataUrl);
  const w = Math.min(480, img.naturalWidth || img.width);
  const h = Math.max(40, Math.round(((img.naturalHeight || img.height) / Math.max(1, img.naturalWidth || img.width)) * w));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [];
  ctx.drawImage(img, 0, 0, w, h);
  const id = ctx.getImageData(0, 0, w, h);
  c.width = 0;
  c.height = 0;
  return detectMultipleReceiptsFromRgba(id.data, w, h);
}

/**
 * Extracts each detected receipt quad from a single multi-receipt photo into its own
 * perspective-rectified, enhanced `ScanPage`.
 */
export async function extractSplitReceiptPages(
  sourceDataUrl: string,
  regions: DetectedReceiptRegion[],
  filter: FilterPreset = 'thermal_receipt'
): Promise<ScanPage[]> {
  const pages: ScanPage[] = [];
  const now = Date.now();
  for (let i = 0; i < regions.length; i++) {
    const reg = regions[i];
    const processed = await processPageNonDestructive(sourceDataUrl, {
      quad: reg.quad,
      edgeCurves: getDefaultEdgeCurves(reg.quad),
      rotation: 0,
      filter,
      adjustments: { ...DEFAULT_ADJUSTMENTS },
      maxDim: 1400,
    });
    pages.push({
      id: `page-split-${now}-${i + 1}`,
      pageNumber: i + 1,
      originalDataUrl: sourceDataUrl,
      processedDataUrl: processed.dataUrl,
      width: processed.width,
      height: processed.height,
      quad: reg.quad,
      edgeCurves: getDefaultEdgeCurves(reg.quad),
      rotation: 0,
      filter,
      adjustments: { ...DEFAULT_ADJUSTMENTS },
      ocrText: `SPLIT RECEIPT #${i + 1}\nExtracted from multi-receipt table capture`,
      annotations: [],
      createdAt: now + i,
    });
  }
  return pages;
}

/**
 * Generates a realistic 3-receipt table photo (dark wood desk with 3 slightly angled receipts:
 * Grocery, Coffee Bar, and Pharmacy) so users can try Multi-Receipt Auto-Split immediately.
 */
export function renderMultiReceiptTableDemoDataUrl(): string {
  const c = document.createElement('canvas');
  c.width = 1200;
  c.height = 820;
  const ctx = c.getContext('2d');
  if (!ctx) return '';

  // Dark walnut desk background with subtle wood grain
  const bg = ctx.createLinearGradient(0, 0, c.width, c.height);
  bg.addColorStop(0, '#2B211C');
  bg.addColorStop(0.5, '#382B24');
  bg.addColorStop(1, '#241B17');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, c.width, c.height);

  ctx.strokeStyle = 'rgba(255,255,255,0.03)';
  ctx.lineWidth = 2;
  for (let y = 12; y < c.height; y += 22) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.bezierCurveTo(400, y + 6, 800, y - 6, c.width, y + 2);
    ctx.stroke();
  }

  const drawReceipt = (
    cx: number,
    cy: number,
    rw: number,
    rh: number,
    angleDeg: number,
    merchant: string,
    date: string,
    items: [string, string][],
    total: string,
    paperColor: string
  ) => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate((angleDeg * Math.PI) / 180);

    // Subtle desk drop shadow
    ctx.fillStyle = 'rgba(0,0,0,0.42)';
    ctx.fillRect(-rw / 2 + 8, -rh / 2 + 10, rw, rh);

    // Receipt thermal paper
    ctx.fillStyle = paperColor;
    ctx.fillRect(-rw / 2, -rh / 2, rw, rh);

    // Merchant header
    ctx.fillStyle = '#262626';
    ctx.font = 'bold 18px monospace';
    ctx.textAlign = 'center';
    ctx.fillText(merchant, 0, -rh / 2 + 42);
    ctx.font = '12px monospace';
    ctx.fillStyle = '#555555';
    ctx.fillText(date, 0, -rh / 2 + 64);

    ctx.strokeStyle = '#999999';
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(-rw / 2 + 18, -rh / 2 + 82);
    ctx.lineTo(rw / 2 - 18, -rh / 2 + 82);
    ctx.stroke();
    ctx.setLineDash([]);

    // Line items
    ctx.font = '13px monospace';
    ctx.fillStyle = '#2B2B2B';
    let y = -rh / 2 + 114;
    for (const [desc, price] of items) {
      ctx.textAlign = 'left';
      ctx.fillText(desc, -rw / 2 + 20, y);
      ctx.textAlign = 'right';
      ctx.fillText(price, rw / 2 - 20, y);
      y += 28;
    }

    ctx.strokeStyle = '#666666';
    ctx.beginPath();
    ctx.moveTo(-rw / 2 + 18, y + 8);
    ctx.lineTo(rw / 2 - 18, y + 8);
    ctx.stroke();

    ctx.font = 'bold 16px monospace';
    ctx.fillStyle = '#111111';
    ctx.textAlign = 'left';
    ctx.fillText('TOTAL', -rw / 2 + 20, y + 36);
    ctx.textAlign = 'right';
    ctx.fillText(total, rw / 2 - 20, y + 36);

    ctx.restore();
  };

  drawReceipt(
    235,
    410,
    270,
    560,
    -3.2,
    'VERDANT GROCERS',
    '2026-12-08 14:22',
    [
      ['ORGANIC OATS', '$5.40'],
      ['ALMOND MILK', '$4.20'],
      ['AVOCADOS (3)', '$6.75'],
      ['SOURDOUGH', '$5.90'],
      ['SPINACH 12OZ', '$3.85'],
      ['TAX (8.2%)', '$2.14'],
    ],
    '$28.24',
    '#F5F3EC'
  );

  drawReceipt(
    605,
    395,
    265,
    510,
    2.4,
    'ROASTERY LAB',
    '2026-12-08 09:11',
    [
      ['FLAT WHITE', '$5.25'],
      ['MATCHA LATTE', '$6.10'],
      ['CROISSANT', '$4.50'],
      ['OAT UPGRADE', '$0.75'],
      ['TAX', '$1.36'],
    ],
    '$17.96',
    '#F8F7F2'
  );

  drawReceipt(
    965,
    425,
    265,
    540,
    -1.8,
    'CITY PHARMACY',
    '2026-12-07 18:45',
    [
      ['VITAMIN D3', '$14.50'],
      ['BANDAGES 40CT', '$6.99'],
      ['SALINE SPRAY', '$8.40'],
      ['HAND CREAM', '$7.25'],
      ['TAX', '$2.97'],
    ],
    '$40.11',
    '#F2EFE6'
  );

  return c.toDataURL('image/jpeg', 0.92);
}
