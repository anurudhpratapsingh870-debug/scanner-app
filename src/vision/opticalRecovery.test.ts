import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyBleedThroughSuppression,
  applyFingerEdgeRemoval,
  applyFoldCreaseFlattening,
  applyMoireRemoval,
  computeLiveOpticalMeter,
  detectAutoOrientation,
} from './opticalRecovery';
import { applyFilterAndAdjustments } from './imageProcessor';
import { DEFAULT_ADJUSTMENTS } from '../types/document';

function makeSolidCanvas(w: number, h: number, r: number, g: number, b: number): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < buf.length; i += 4) {
    buf[i] = r;
    buf[i + 1] = g;
    buf[i + 2] = b;
    buf[i + 3] = 255;
  }
  return buf;
}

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

function sampleLum(buf: Uint8ClampedArray, w: number, x: number, y: number): number {
  const p = (y * w + x) * 4;
  return 0.299 * buf[p] + 0.587 * buf[p + 1] + 0.114 * buf[p + 2];
}

test('1. Finger & Thumb Edge Removal inpaints border-connected thumb while preserving interior warm stamp', () => {
  const w = 140;
  const h = 140;
  const buf = makeSolidCanvas(w, h, 245, 244, 240);

  // Border-anchored thumb intruding from left edge (skin tone: rgb(208, 152, 122))
  fillRect(buf, w, h, 0, 50, 20, 38, 208, 152, 122);

  // Interior warm skin-like portrait/stamp NOT touching any border (must remain untouched!)
  fillRect(buf, w, h, 64, 58, 22, 24, 208, 152, 122);

  const cleaned = applyFingerEdgeRemoval(buf, w, h, 90);

  // Left-edge thumb center should be cleanly lifted toward paper background (~244)
  const thumbLumBefore = sampleLum(buf, w, 8, 68);
  const thumbLumAfter = sampleLum(cleaned, w, 8, 68);
  assert.ok(
    thumbLumAfter > thumbLumBefore + 55 && thumbLumAfter > 225,
    `Expected border thumb to be inpainted toward paper (${thumbLumBefore.toFixed(1)} -> ${thumbLumAfter.toFixed(1)})`
  );

  // Interior warm region must be 100% preserved
  const innerP = (70 * w + 74) * 4;
  assert.equal(cleaned[innerP], 208);
  assert.equal(cleaned[innerP + 1], 152);
  assert.equal(cleaned[innerP + 2], 122);
});

test('2. Moire & Screen-Grid Removal strips RGB rainbow interference while keeping crisp black text', () => {
  const w = 120;
  const h = 100;
  const buf = makeSolidCanvas(w, h, 238, 238, 238);

  // Inject periodic rainbow screen moire across the paper
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      const wave = Math.sin(x * 1.15 + y * 0.45);
      buf[p] = Math.max(0, Math.min(255, Math.round(230 + wave * 24)));
      buf[p + 1] = Math.max(0, Math.min(255, Math.round(230 - wave * 18)));
      buf[p + 2] = Math.max(0, Math.min(255, Math.round(230 + Math.cos(x * 1.15) * 24)));
    }
  }
  // Sharp black text stroke
  fillRect(buf, w, h, 20, 46, 80, 6, 22, 22, 22);

  const chromaEnergy = (arr: Uint8ClampedArray) => {
    let sum = 0;
    let cnt = 0;
    for (let y = 10; y < 35; y++) {
      for (let x = 10; x < w - 10; x++) {
        const p = (y * w + x) * 4;
        sum += Math.max(arr[p], arr[p + 1], arr[p + 2]) - Math.min(arr[p], arr[p + 1], arr[p + 2]);
        cnt++;
      }
    }
    return sum / cnt;
  };

  const beforeChroma = chromaEnergy(buf);
  const cleaned = applyMoireRemoval(buf, w, h, 85);
  const afterChroma = chromaEnergy(cleaned);

  assert.ok(
    afterChroma < beforeChroma * 0.4,
    `Expected rainbow moire chroma to drop by >60% (${beforeChroma.toFixed(1)} -> ${afterChroma.toFixed(1)})`
  );
  // Black text stroke must remain dark
  assert.ok(sampleLum(cleaned, w, 55, 49) < 48, 'Expected dark text stroke to remain crisp');
});

test('3. Double-Sided Bleed-Through Suppression clears faint reverse ink while preserving dark front ink', () => {
  const w = 120;
  const h = 100;
  const buf = makeSolidCanvas(w, h, 242, 242, 240);

  // Dark front-side text bar
  fillRect(buf, w, h, 16, 22, 88, 6, 28, 28, 28);
  // Faint reverse-side bleed-through ghost bar (lum ~192)
  fillRect(buf, w, h, 16, 62, 88, 6, 192, 192, 190);

  const cleaned = applyBleedThroughSuppression(buf, w, h, 85);
  const frontLum = sampleLum(cleaned, w, 50, 25);
  const ghostLum = sampleLum(cleaned, w, 50, 65);

  assert.ok(frontLum < 45, `Front-side dark ink should stay dark, got ${frontLum.toFixed(1)}`);
  assert.ok(ghostLum > 228, `Reverse bleed-through ghost should lift toward paper, got ${ghostLum.toFixed(1)}`);
});

test('4. Fold-Crease Shadow Flattening lifts sharp horizontal fold shadow toward clean paper', () => {
  const w = 140;
  const h = 120;
  const buf = makeSolidCanvas(w, h, 242, 242, 240);

  // Horizontal pocket-fold shadow ridge across middle of page
  fillRect(buf, w, h, 0, 56, w, 8, 162, 162, 160);
  // Dark text line outside crease
  fillRect(buf, w, h, 20, 26, 95, 5, 25, 25, 25);

  const cleaned = applyFoldCreaseFlattening(buf, w, h, 90);
  const creaseBefore = sampleLum(buf, w, 70, 60);
  const creaseAfter = sampleLum(cleaned, w, 70, 60);

  assert.ok(
    creaseAfter > creaseBefore + 45,
    `Expected fold crease luminance to flatten toward paper (${creaseBefore.toFixed(1)} -> ${creaseAfter.toFixed(1)})`
  );
  assert.ok(sampleLum(cleaned, w, 60, 28) < 42, 'Text line should remain dark');
});

test('5. Whiteboard Markers & Chalkboard Mode presets preserve colored ink & clean backgrounds', () => {
  // Whiteboard: slightly gray glossy board with red marker & blue marker
  const w = 80;
  const h = 80;
  const wb = makeSolidCanvas(w, h, 212, 215, 218);
  fillRect(wb, w, h, 14, 24, 52, 5, 210, 58, 52); // red marker
  fillRect(wb, w, h, 14, 48, 52, 5, 48, 92, 215); // blue marker

  const wbOut = applyFilterAndAdjustments(
    { data: wb, width: w, height: h, colorSpace: 'srgb' } as ImageData,
    'whiteboard',
    { ...DEFAULT_ADJUSTMENTS, deblurStrength: 0, sharpness: 0 }
  );
  // Background should be pure white
  assert.ok(sampleLum(wbOut.data, w, 5, 5) > 250, 'Whiteboard background should be pure white');
  // Red marker stays strongly red (R >> G,B)
  const rp = (26 * w + 35) * 4;
  assert.ok(wbOut.data[rp] > wbOut.data[rp + 1] + 90, 'Red whiteboard marker should stay vivid red');
  // Blue marker stays strongly blue (B >> R,G)
  const bp = (50 * w + 35) * 4;
  assert.ok(wbOut.data[bp + 2] > wbOut.data[bp] + 90, 'Blue whiteboard marker should stay vivid blue');

  // Chalkboard: dusty dark slate with pale white chalk
  const cb = makeSolidCanvas(w, h, 64, 78, 72);
  fillRect(cb, w, h, 16, 36, 48, 6, 195, 200, 194);
  const cbOut = applyFilterAndAdjustments(
    { data: cb, width: w, height: h, colorSpace: 'srgb' } as ImageData,
    'chalkboard',
    { ...DEFAULT_ADJUSTMENTS, deblurStrength: 0, sharpness: 0 }
  );
  assert.ok(sampleLum(cbOut.data, w, 5, 5) < 42, 'Chalkboard background should become deep clean dark slate');
  assert.ok(sampleLum(cbOut.data, w, 40, 39) > 215, 'Chalk strokes should pop brightly');
});

test('6. Faded Thermal-Receipt Ink Booster rescues barely legible sun-faded text', () => {
  const w = 100;
  const h = 80;
  // Yellowed thermal paper (lum ~234) with very faint faded gray text (lum ~204, only 30pt dip!)
  const buf = makeSolidCanvas(w, h, 238, 234, 222);
  fillRect(buf, w, h, 18, 36, 64, 4, 206, 203, 196);

  const res = applyFilterAndAdjustments(
    { data: buf, width: w, height: h, colorSpace: 'srgb' } as ImageData,
    'thermal_receipt',
    { ...DEFAULT_ADJUSTMENTS, deblurStrength: 0, sharpness: 0 }
  );

  assert.ok(sampleLum(res.data, w, 5, 5) > 250, 'Faded thermal paper should whiten to #FFFFFF');
  assert.ok(
    sampleLum(res.data, w, 45, 38) < 110,
    `Faded thermal text should be boosted to dark ink, got ${sampleLum(res.data, w, 45, 38).toFixed(1)}`
  );
});

test('7. Stamp & Wet-Signature Preservation whitens yellowed paper to #FFFFFF while keeping blue sig & red stamp', () => {
  const w = 100;
  const h = 100;
  // Aged yellowed paper (#EFE6CE)
  const buf = makeSolidCanvas(w, h, 239, 230, 206);
  // Printed black text
  fillRect(buf, w, h, 12, 20, 76, 5, 34, 32, 30);
  // Blue ballpoint wet signature
  fillRect(buf, w, h, 15, 52, 42, 5, 42, 74, 188);
  // Red official rubber stamp
  fillRect(buf, w, h, 62, 66, 22, 16, 198, 44, 42);

  const res = applyFilterAndAdjustments(
    { data: buf, width: w, height: h, colorSpace: 'srgb' } as ImageData,
    'stamp_signature',
    { ...DEFAULT_ADJUSTMENTS, deblurStrength: 0, sharpness: 0 }
  );

  // Paper must be pure #FFFFFF
  const pp = (5 * w + 5) * 4;
  assert.equal(res.data[pp], 255);
  assert.equal(res.data[pp + 1], 255);
  assert.equal(res.data[pp + 2], 255);

  // Blue signature must retain dominant blue channel
  const sp = (54 * w + 32) * 4;
  assert.ok(res.data[sp + 2] > res.data[sp] + 75, 'Wet blue signature must stay distinctly blue');

  // Red stamp must retain dominant red channel
  const stp = (74 * w + 72) * 4;
  assert.ok(res.data[stp] > res.data[stp + 2] + 90, 'Red official stamp must stay distinctly red');
});

test('8. Auto-Orientation detects upright (0°), upside-down (180°), and sideways (90°/270°) text pages', () => {
  // Helper: render LTR paragraph with aligned left margin and varied line lengths
  const w = 160;
  const h = 200;
  const upright = makeSolidCanvas(w, h, 248, 248, 248);
  const lineLengths = [110, 96, 62, 118, 48, 102, 76, 114, 52];
  lineLengths.forEach((len, idx) => {
    fillRect(upright, w, h, 18, 22 + idx * 16, len, 4, 24, 24, 24);
  });

  const det0 = detectAutoOrientation(upright, w, h);
  assert.equal(det0.rotationDelta, 0, `Upright page should return 0°, got ${det0.rotationDelta}°`);

  // Rotate upright 180° -> should detect rotationDelta = 180
  const rot180 = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const si = (y * w + x) * 4;
      const di = ((h - 1 - y) * w + (w - 1 - x)) * 4;
      rot180[di] = upright[si];
      rot180[di + 1] = upright[si + 1];
      rot180[di + 2] = upright[si + 2];
      rot180[di + 3] = 255;
    }
  }
  const det180 = detectAutoOrientation(rot180, w, h);
  assert.equal(det180.rotationDelta, 180, `Upside-down page should return 180°, got ${det180.rotationDelta}°`);

  // Rotate upright 90° CCW (so it needs +90° CW to fix): (x,y) -> (y, w-1-x) in (h x w) canvas
  const rot90ccw = new Uint8ClampedArray(h * w * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = y;
      const dy = w - 1 - x;
      const si = (y * w + x) * 4;
      const di = (dy * h + dx) * 4;
      rot90ccw[di] = upright[si];
      rot90ccw[di + 1] = upright[si + 1];
      rot90ccw[di + 2] = upright[si + 2];
      rot90ccw[di + 3] = 255;
    }
  }
  const det90 = detectAutoOrientation(rot90ccw, h, w);
  assert.equal(det90.rotationDelta, 90, `90° CCW sideways page should return 90°, got ${det90.rotationDelta}°`);
});

test('9. Live Focus & Exposure Quality Meter distinguishes sharp balanced frame vs blurry or dark frame', () => {
  const w = 120;
  const h = 120;
  const sharp = makeSolidCanvas(w, h, 200, 200, 200);
  for (let y = 16; y < 104; y += 10) {
    for (let x = 16; x < 104; x += 6) {
      fillRect(sharp, w, h, x, y, 3, 5, 25, 25, 25);
    }
  }
  const blurry = makeSolidCanvas(w, h, 185, 185, 185);
  const dark = makeSolidCanvas(w, h, 42, 42, 42);

  const mSharp = computeLiveOpticalMeter(sharp, w, h);
  const mBlurry = computeLiveOpticalMeter(blurry, w, h);
  const mDark = computeLiveOpticalMeter(dark, w, h);

  assert.ok(mSharp.focusScore > 65, `Sharp frame should score >65, got ${mSharp.focusScore}`);
  assert.equal(mSharp.overallReady, true);
  assert.ok(mBlurry.focusScore < 15, `Blurry flat frame should score <15, got ${mBlurry.focusScore}`);
  assert.equal(mBlurry.overallReady, false);
  assert.equal(mDark.exposureLabel, 'Underexposed');
  assert.ok(mDark.exposureEv < -1.0);
});
