import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyFineDeskewRotation,
  applySpecularGlareReduction,
  detectFineDeskewAngle,
} from './deskewAndGlare';

/**
 * Generates a synthetic document page with horizontal dark text bands on white paper,
 * optionally rotated by `tiltDeg` degrees.
 */
function buildSyntheticTextPage(width: number, height: number, tiltDeg: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  rgba.fill(255);
  const cx = width / 2;
  const cy = height / 2;
  const rad = (tiltDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // Inverse map into un-tilted page space
      const dx = x - cx;
      const dy = y - cy;
      const ux = dx * cosA + dy * sinA + cx;
      const uy = -dx * sinA + dy * cosA + cy;

      if (ux < width * 0.14 || ux > width * 0.86 || uy < height * 0.14 || uy > height * 0.86) {
        continue;
      }

      // Draw crisp horizontal text lines every 16px, height 4px, with small word gaps
      const band = ((uy % 16) + 16) % 16;
      const word = ((ux % 22) + 22) % 22;
      if (band < 4 && word < 17) {
        const idx = (y * width + x) * 4;
        rgba[idx] = 28;
        rgba[idx + 1] = 28;
        rgba[idx + 2] = 32;
        rgba[idx + 3] = 255;
      }
    }
  }
  return rgba;
}

test('detectFineDeskewAngle recovers known +5 deg tilt and stays near 0 deg on level pages', () => {
  const levelPage = buildSyntheticTextPage(240, 320, 0);
  const { angleDeg: levelAngle } = detectFineDeskewAngle(levelPage, 240, 320);
  assert.ok(Math.abs(levelAngle) <= 0.6, `Expected ~0° on level page, got ${levelAngle}°`);

  const tiltedPage = buildSyntheticTextPage(240, 320, 5);
  const { angleDeg: correction } = detectFineDeskewAngle(tiltedPage, 240, 320);
  // Rotating the tilted page by `correction` should bring its residual tilt near 0°
  const corrected = applyFineDeskewRotation(tiltedPage, 240, 320, correction);
  const { angleDeg: residual } = detectFineDeskewAngle(corrected, 240, 320);
  assert.ok(
    Math.abs(correction) >= 3.5 && Math.abs(correction) <= 6.5,
    `Expected ~5° magnitude correction, got ${correction}°`
  );
  assert.ok(
    Math.abs(residual) <= 1.2,
    `Expected residual tilt after deskew <= 1.2°, got ${residual}°`
  );
});

test('applyFineDeskewRotation preserves dimensions and white border margins', () => {
  const src = buildSyntheticTextPage(160, 200, 4);
  const out = applyFineDeskewRotation(src, 160, 200, -4);
  assert.equal(out.length, src.length);
  // Corner pixel should remain clean paper white (>= 240)
  assert.ok(out[0] >= 240 && out[1] >= 240 && out[2] >= 240 && out[3] === 255);
});

test('applySpecularGlareReduction attenuates glossy bright hotspot while leaving uniform white paper intact', () => {
  const w = 120;
  const h = 120;
  const rgba = new Uint8ClampedArray(w * h * 4);

  // Mid-tone matte receipt surface (RGB ~ 165, 155, 145) with a bright desaturated glare spot in the center
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const dist = Math.hypot(x - 60, y - 60);
      if (dist < 10) {
        rgba[idx] = 252;
        rgba[idx + 1] = 251;
        rgba[idx + 2] = 250;
      } else {
        rgba[idx] = 165;
        rgba[idx + 1] = 155;
        rgba[idx + 2] = 145;
      }
      rgba[idx + 3] = 255;
    }
  }

  const reduced = applySpecularGlareReduction(new Uint8ClampedArray(rgba), w, h, 85);
  const centerIdx = (60 * w + 60) * 4;
  const cornerIdx = (4 * w + 4) * 4;

  // Center glare peak should be meaningfully reduced toward surrounding tone
  assert.ok(
    reduced[centerIdx] < rgba[centerIdx] - 25,
    `Expected glare peak reduced from ${rgba[centerIdx]} by >25, got ${reduced[centerIdx]}`
  );
  // Unaffected matte corner should stay unchanged
  assert.equal(reduced[cornerIdx], rgba[cornerIdx]);

  // Uniform pure white page should stay pure white (no darkening of normal white margins)
  const whitePage = new Uint8ClampedArray(w * h * 4).fill(255);
  const whiteAfter = applySpecularGlareReduction(whitePage, w, h, 100);
  assert.equal(whiteAfter[centerIdx], 255);
});
