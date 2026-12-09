import test from 'node:test';
import assert from 'node:assert/strict';
import { detectMultipleReceiptsFromRgba } from './multiReceiptSplit';
import { computeVerticalOverlapRgba, stitchRgbaFramesVertically, type RgbaFrame } from './receiptStitcher';

function fillRect(
  buf: Uint8ClampedArray,
  w: number,
  h: number,
  x0: number,
  y0: number,
  rw: number,
  rh: number,
  r: number,
  g: number,
  b: number
): void {
  const xe = Math.min(w, x0 + rw);
  const ye = Math.min(h, y0 + rh);
  for (let y = Math.max(0, y0); y < ye; y++) {
    for (let x = Math.max(0, x0); x < xe; x++) {
      const p = (y * w + x) * 4;
      buf[p] = r;
      buf[p + 1] = g;
      buf[p + 2] = b;
      buf[p + 3] = 255;
    }
  }
}

test('10. Multi-Receipt Auto-Split detects 3 distinct receipts on a dark table in reading order', () => {
  const w = 300;
  const h = 200;
  const buf = new Uint8ClampedArray(w * h * 4);
  // Dark wood table
  fillRect(buf, w, h, 0, 0, w, h, 42, 34, 28);

  // 3 separate bright paper receipts side-by-side with dark text lines
  fillRect(buf, w, h, 18, 28, 72, 144, 244, 242, 236);
  fillRect(buf, w, h, 114, 22, 72, 138, 246, 245, 240);
  fillRect(buf, w, h, 210, 32, 72, 140, 242, 240, 234);

  const regions = detectMultipleReceiptsFromRgba(buf, w, h);
  assert.equal(regions.length, 3, `Expected 3 detected receipts, got ${regions.length}`);

  // Reading order left-to-right
  const centersX = regions.map((r) => (r.quad[0].x + r.quad[2].x) * 0.5);
  assert.ok(centersX[0] < centersX[1] && centersX[1] < centersX[2], 'Receipts must be sorted left-to-right');
  for (const reg of regions) {
    assert.ok(reg.confidence > 0.7, `Expected high OBB confidence, got ${reg.confidence}`);
  }
});

test('11. Long-Receipt Panorama Stitcher recovers exact vertical overlap & horizontal drift via ZNCC', () => {
  const w = 160;
  const fullH = 340;
  const master = new Uint8ClampedArray(w * fullH * 4);
  fillRect(master, w, fullH, 0, 0, w, fullH, 246, 245, 240);

  // Unique asymmetric receipt line patterns every 20px so ZNCC has unique unambiguous alignment
  const patternWidths = [74, 52, 98, 40, 86, 60, 108, 46, 92, 66, 102, 38, 84, 70, 96];
  patternWidths.forEach((pw, idx) => {
    const y = 18 + idx * 20;
    const xStart = 18 + ((idx * 13) % 18);
    fillRect(master, w, fullH, xStart, y, pw, 5, 28, 28, 28);
    // Right-aligned price block
    fillRect(master, w, fullH, w - 34, y, 18, 5, 36, 36, 36);
  });

  // Slice into 2 frames of height 200 with exact ground-truth overlap = 60px and shiftX = +4px
  const frameH = 200;
  const gtOverlap = 60;
  const gtShiftX = 4;

  const topRgba = new Uint8ClampedArray(w * frameH * 4);
  topRgba.set(master.subarray(0, w * frameH * 4));

  const botRgba = new Uint8ClampedArray(w * frameH * 4);
  fillRect(botRgba, w, frameH, 0, 0, w, frameH, 246, 245, 240);
  const startY = frameH - gtOverlap; // 140
  for (let y = 0; y < frameH; y++) {
    for (let x = 0; x < w; x++) {
      const mx = x + gtShiftX; // bottom image shifted right by +4px in master => needs shiftX = +4 to align
      const my = startY + y;
      if (mx >= 0 && mx < w && my < fullH) {
        const si = (my * w + mx) * 4;
        const di = (y * w + x) * 4;
        botRgba[di] = master[si];
        botRgba[di + 1] = master[si + 1];
        botRgba[di + 2] = master[si + 2];
        botRgba[di + 3] = 255;
      }
    }
  }

  const f1: RgbaFrame = { rgba: topRgba, width: w, height: frameH };
  const f2: RgbaFrame = { rgba: botRgba, width: w, height: frameH };

  const match = computeVerticalOverlapRgba(f1, f2);
  assert.ok(
    Math.abs(match.overlapPx - gtOverlap) <= 2,
    `Expected overlap ~${gtOverlap}px, got ${match.overlapPx}px`
  );
  assert.ok(
    Math.abs(match.shiftX - gtShiftX) <= 2,
    `Expected shiftX ~${gtShiftX}px, got ${match.shiftX}px`
  );
  assert.ok(match.confidence > 0.85, `Expected ZNCC confidence > 0.85, got ${match.confidence.toFixed(3)}`);

  const stitched = stitchRgbaFramesVertically([f1, f2]);
  assert.equal(stitched.width, w);
  assert.ok(
    Math.abs(stitched.height - fullH) <= 2,
    `Expected stitched height ~${fullH}px, got ${stitched.height}px`
  );
  assert.equal(stitched.seams.length, 1);
});
