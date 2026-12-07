import { loadImageElement } from './imageProcessor';

export interface LayoutRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TwoSideIdBoxes {
  front: LayoutRect;
  back: LayoutRect;
}

export interface BookSplitRects {
  left: LayoutRect;
  right: LayoutRect;
}

/**
 * Pure geometry calculator for placing Front & Back of an ID / Business Card
 * centered vertically onto a printable A4 sheet (ISO 216 aspect ratio 1:1.414).
 */
export function computeIdCardLayoutBoxes(
  sheetWidth: number,
  sheetHeight: number,
  cardAspectRatio = 1.586 // ISO/IEC 7810 ID-1 standard credit/ID card ratio (85.6mm x 53.98mm)
): TwoSideIdBoxes {
  const maxCardW = Math.round(sheetWidth * 0.68);
  const maxCardH = Math.round(sheetHeight * 0.34);
  let cardW = maxCardW;
  let cardH = Math.round(cardW / cardAspectRatio);
  if (cardH > maxCardH) {
    cardH = maxCardH;
    cardW = Math.round(cardH * cardAspectRatio);
  }

  const x = Math.round((sheetWidth - cardW) / 2);
  const verticalGap = Math.round(sheetHeight * 0.08);
  const totalBlockH = cardH * 2 + verticalGap;
  const startY = Math.round((sheetHeight - totalBlockH) / 2);

  return {
    front: { x, y: startY, width: cardW, height: cardH },
    back: { x, y: startY + cardH + verticalGap, width: cardW, height: cardH },
  };
}

/**
 * Pure geometry calculator for splitting a 2-page open book spread into clean left & right pages,
 * optionally trimming the dark center spine gutter.
 */
export function computeBookSplitRects(
  imgWidth: number,
  imgHeight: number,
  splitRatio = 0.5,
  gutterTrimRatio = 0.015
): BookSplitRects {
  const clampedSplit = Math.max(0.25, Math.min(0.75, splitRatio));
  const clampedGutter = Math.max(0, Math.min(0.06, gutterTrimRatio));
  const splitX = Math.round(imgWidth * clampedSplit);
  const gutterHalfPx = Math.round(imgWidth * clampedGutter);

  const leftW = Math.max(1, splitX - gutterHalfPx);
  const rightX = Math.min(imgWidth - 1, splitX + gutterHalfPx);
  const rightW = Math.max(1, imgWidth - rightX);

  return {
    left: { x: 0, y: 0, width: leftW, height: imgHeight },
    right: { x: rightX, y: 0, width: rightW, height: imgHeight },
  };
}

/**
 * Composites Front and Back ID card images onto a single crisp printable A4 page (1240x1754)
 * with rounded card borders and optional cut marks.
 */
export async function composeTwoSideIdSheet(
  frontDataUrl: string,
  backDataUrl: string,
  options: { showLabels?: boolean; showCutMarks?: boolean; sheetWidth?: number; sheetHeight?: number } = {}
): Promise<{ dataUrl: string; width: number; height: number }> {
  const sheetW = options.sheetWidth ?? 1240;
  const sheetH = options.sheetHeight ?? 1754;
  const showLabels = options.showLabels ?? true;
  const showCutMarks = options.showCutMarks ?? true;

  const [frontImg, backImg] = await Promise.all([
    loadImageElement(frontDataUrl),
    loadImageElement(backDataUrl),
  ]);

  const canvas = document.createElement('canvas');
  canvas.width = sheetW;
  canvas.height = sheetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');

  // Clean white A4 background
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, sheetW, sheetH);

  // Subtle header watermark
  ctx.fillStyle = '#71717A';
  ctx.font = '600 22px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('ID CARD TWO-SIDE LAYOUT (A4)', sheetW / 2, 84);

  const boxes = computeIdCardLayoutBoxes(sheetW, sheetH);

  const drawCard = (img: HTMLImageElement, box: LayoutRect, label: string) => {
    const r = 24;
    ctx.save();
    ctx.shadowColor = 'rgba(17, 17, 20, 0.14)';
    ctx.shadowBlur = 18;
    ctx.shadowOffsetY = 6;
    ctx.beginPath();
    ctx.roundRect(box.x, box.y, box.width, box.height, r);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.roundRect(box.x, box.y, box.width, box.height, r);
    ctx.clip();
    ctx.drawImage(img, box.x, box.y, box.width, box.height);
    ctx.restore();

    ctx.strokeStyle = '#D4D4D8';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(box.x, box.y, box.width, box.height, r);
    ctx.stroke();

    if (showCutMarks) {
      const m = 18;
      ctx.strokeStyle = '#A1A1AA';
      ctx.lineWidth = 2;
      const corners = [
        [box.x - 10, box.y - 10, 1, 1],
        [box.x + box.width + 10, box.y - 10, -1, 1],
        [box.x - 10, box.y + box.height + 10, 1, -1],
        [box.x + box.width + 10, box.y + box.height + 10, -1, -1],
      ];
      for (const [cx, cy, dx, dy] of corners) {
        ctx.beginPath();
        ctx.moveTo(cx, cy + dy * m);
        ctx.lineTo(cx, cy);
        ctx.lineTo(cx + dx * m, cy);
        ctx.stroke();
      }
    }

    if (showLabels) {
      ctx.fillStyle = '#52525B';
      ctx.font = '600 18px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(label, box.x + box.width / 2, box.y - 22);
    }
  };

  drawCard(frontImg, boxes.front, 'FRONT SIDE');
  drawCard(backImg, boxes.back, 'BACK SIDE');

  return {
    dataUrl: canvas.toDataURL('image/jpeg', 0.94),
    width: sheetW,
    height: sheetH,
  };
}

/**
 * Splits a 2-page open book spread image cleanly into Left Page and Right Page data URLs.
 */
export async function splitBookSpreadImage(
  spreadDataUrl: string,
  splitRatio = 0.5,
  gutterTrimRatio = 0.015
): Promise<{
  left: { dataUrl: string; width: number; height: number };
  right: { dataUrl: string; width: number; height: number };
}> {
  const img = await loadImageElement(spreadDataUrl);
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  const rects = computeBookSplitRects(w, h, splitRatio, gutterTrimRatio);

  const cropRect = (r: LayoutRect) => {
    const c = document.createElement('canvas');
    c.width = r.width;
    c.height = r.height;
    const ctx = c.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    ctx.drawImage(img, r.x, r.y, r.width, r.height, 0, 0, r.width, r.height);
    return {
      dataUrl: c.toDataURL('image/jpeg', 0.94),
      width: r.width,
      height: r.height,
    };
  };

  return {
    left: cropRect(rects.left),
    right: cropRect(rects.right),
  };
}
