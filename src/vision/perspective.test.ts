import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyHomography,
  assessCaptureQuality,
  computeHomography,
  computeOutputDimensions,
  computeQuadStability,
  detectDocumentQuadFromGrayscale,
  orderQuadPoints,
} from './perspective';
import type { QuadPoints } from '../types/document';

test('orderQuadPoints sorts arbitrary corner order into TL, TR, BR, BL', () => {
  const unordered = [
    { x: 0.9, y: 0.85 }, // BR
    { x: 0.12, y: 0.1 }, // TL
    { x: 0.15, y: 0.9 }, // BL
    { x: 0.88, y: 0.14 }, // TR
  ];
  const ordered = orderQuadPoints(unordered);
  assert.deepEqual(ordered[0], { x: 0.12, y: 0.1 });
  assert.deepEqual(ordered[1], { x: 0.88, y: 0.14 });
  assert.deepEqual(ordered[2], { x: 0.9, y: 0.85 });
  assert.deepEqual(ordered[3], { x: 0.15, y: 0.9 });
});

test('computeHomography maps a skewed trapezoid precisely to a target rectangle', () => {
  const src: QuadPoints = [
    { x: 120, y: 80 },
    { x: 680, y: 110 },
    { x: 740, y: 920 },
    { x: 70, y: 890 },
  ];
  const dst: QuadPoints = [
    { x: 0, y: 0 },
    { x: 600, y: 0 },
    { x: 600, y: 800 },
    { x: 0, y: 800 },
  ];

  const H = computeHomography(src, dst);
  for (let i = 0; i < 4; i++) {
    const projected = applyHomography(H, src[i].x, src[i].y);
    assert.ok(Math.abs(projected.x - dst[i].x) < 1e-4, `Corner ${i} x mismatch: ${projected.x}`);
    assert.ok(Math.abs(projected.y - dst[i].y) < 1e-4, `Corner ${i} y mismatch: ${projected.y}`);
  }
});

test('detectDocumentQuadFromGrayscale locates bright white page on dark desk', () => {
  const w = 120;
  const h = 160;
  const gray = new Uint8Array(w * h);
  gray.fill(25); // dark desk

  // White document from x=20..100, y=24..136
  for (let y = 24; y <= 136; y++) {
    for (let x = 20; x <= 100; x++) {
      gray[y * w + x] = 240;
    }
  }

  const { quad, confidence } = detectDocumentQuadFromGrayscale(gray, w, h);
  assert.ok(confidence > 0.65, `Expected confident detection, got ${confidence}`);
  assert.ok(Math.abs(quad[0].x - 20 / w) < 0.05);
  assert.ok(Math.abs(quad[0].y - 24 / h) < 0.05);
  assert.ok(Math.abs(quad[2].x - 100 / w) < 0.05);
  assert.ok(Math.abs(quad[2].y - 136 / h) < 0.05);
});

test('assessCaptureQuality flags low-light and sharp high-contrast scenes accurately', () => {
  const w = 64;
  const h = 64;
  const dark = new Uint8Array(w * h).fill(20);
  const darkMetrics = assessCaptureQuality(dark, w, h);
  assert.equal(darkMetrics.isLowLight, true);
  assert.equal(darkMetrics.verdict, 'low_light');

  // Crisp checkerboard text-like contrast on bright paper
  const sharp = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      sharp[y * w + x] = (x % 4 === 0 && y % 4 === 0) ? 20 : 210;
    }
  }
  const sharpMetrics = assessCaptureQuality(sharp, w, h);
  assert.equal(sharpMetrics.isLowLight, false);
  assert.equal(sharpMetrics.isBlurry, false);
  assert.equal(sharpMetrics.verdict, 'ready');
});

test('computeOutputDimensions respects maxDim and aspect ratio', () => {
  const quad: QuadPoints = [
    { x: 0.1, y: 0.1 },
    { x: 0.9, y: 0.1 },
    { x: 0.9, y: 0.9 },
    { x: 0.1, y: 0.9 },
  ];
  const dims = computeOutputDimensions(quad, 3000, 4000, 1200);
  assert.equal(dims.height, 1200);
  assert.equal(dims.width, 900);
});

test('computeQuadStability returns 1 for identical quads and lower for drifted quads', () => {
  const a: QuadPoints = [
    { x: 0.1, y: 0.1 },
    { x: 0.9, y: 0.1 },
    { x: 0.9, y: 0.9 },
    { x: 0.1, y: 0.9 },
  ];
  assert.equal(computeQuadStability(a, a), 1);
  const drifted: QuadPoints = [
    { x: 0.2, y: 0.2 },
    { x: 0.8, y: 0.1 },
    { x: 0.9, y: 0.9 },
    { x: 0.1, y: 0.9 },
  ];
  assert.ok(computeQuadStability(a, drifted) < 0.3);
});
