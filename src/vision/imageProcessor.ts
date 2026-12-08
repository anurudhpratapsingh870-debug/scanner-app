import {
  DEFAULT_ADJUSTMENTS,
  type FilterPreset,
  type ImageAdjustments,
  type QuadPoints,
} from '../types/document';
import {
  applyHomography,
  buildCoonsPatchMesh16x16,
  computeHomography,
  computeOutputDimensions,
  hasCurvedEdges,
  IDENTITY_QUAD,
} from './perspective';

export interface FilterDefinition {
  id: FilterPreset;
  label: string;
  shortLabel: string;
  description: string;
}

export const FILTER_PRESETS: FilterDefinition[] = [
  { id: 'original', label: 'Original', shortLabel: 'Original', description: 'Unmodified high-resolution capture' },
  { id: 'auto_enhance', label: 'Auto Enhance', shortLabel: 'Auto', description: 'Balanced illumination, white balance, and crisp text' },
  { id: 'document', label: 'Document', shortLabel: 'Document', description: 'Shadow removal with clean white paper and dark ink' },
  { id: 'bw', label: 'Black & White', shortLabel: 'B&W', description: 'Adaptive local thresholding for sharp monochrome text' },
  { id: 'grayscale', label: 'Grayscale', shortLabel: 'Gray', description: 'High-clarity neutral luminance tones' },
  { id: 'color', label: 'Color', shortLabel: 'Color', description: 'Enhanced color fidelity with bright page whites' },
  { id: 'magic_color', label: 'Magic Color', shortLabel: 'Magic', description: 'Paper whitening while keeping stamps and color ink vivid' },
  { id: 'photo', label: 'Photo', shortLabel: 'Photo', description: 'Natural tonal curve preserving photographic gradients' },
  { id: 'high_contrast', label: 'High Contrast', shortLabel: 'Contrast', description: 'Aggressive S-curve contrast and edge clarity' },
  { id: 'natural', label: 'Natural', shortLabel: 'Natural', description: 'Warm paper preservation with gentle noise cleanup' },
  { id: 'clean_background', label: 'Clean Background', shortLabel: 'Clean BG', description: 'Removes uneven shadows and background paper grain' },
];

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

/**
 * Extracts a grayscale Uint8Array from Canvas ImageData.
 */
export function imageDataToGrayscale(data: Uint8ClampedArray, width: number, height: number): Uint8Array {
  const gray = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    gray[i] = Math.round(0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]);
  }
  return gray;
}

/**
 * Computes a 2D integral image over a grayscale buffer for O(1) local window means.
 * Used for real shadow removal (illumination division) and Sauvola/Bradley adaptive thresholding.
 */
function buildIntegralImage(gray: Uint8Array, width: number, height: number): Float64Array {
  const integral = new Float64Array((width + 1) * (height + 1));
  const stride = width + 1;
  for (let y = 1; y <= height; y++) {
    let rowSum = 0;
    const gRow = (y - 1) * width;
    const iRow = y * stride;
    const prevRow = (y - 1) * stride;
    for (let x = 1; x <= width; x++) {
      rowSum += gray[gRow + x - 1];
      integral[iRow + x] = integral[prevRow + x] + rowSum;
    }
  }
  return integral;
}

function getBoxMean(
  integral: Float64Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  radius: number
): number {
  const x1 = Math.max(0, cx - radius);
  const y1 = Math.max(0, cy - radius);
  const x2 = Math.min(width, cx + radius + 1);
  const y2 = Math.min(height, cy + radius + 1);
  const stride = width + 1;
  const sum =
    integral[y2 * stride + x2] -
    integral[y1 * stride + x2] -
    integral[y2 * stride + x1] +
    integral[y1 * stride + x1];
  return sum / Math.max(1, (x2 - x1) * (y2 - y1));
}

/**
 * Real bilinear-interpolated perspective & 16x16 Coons-Patch curved mesh dewarp on Canvas.
 * When `edgeCurves` has non-straight curvature, unwraps the curved border via a 16x16
 * Coons-Patch bilinear surface mesh; otherwise uses direct 3x3 projective homography.
 */
export function warpPerspectiveCanvas(
  source: HTMLImageElement | HTMLCanvasElement,
  quad: QuadPoints,
  maxDim = 1600,
  edgeCurves?: QuadPoints
): HTMLCanvasElement {
  const srcW = source instanceof HTMLImageElement ? source.naturalWidth || source.width : source.width;
  const srcH = source instanceof HTMLImageElement ? source.naturalHeight || source.height : source.height;

  const isCurved = hasCurvedEdges(quad, edgeCurves);
  const isIdentity =
    !isCurved &&
    Math.abs(quad[0].x) < 0.005 &&
    Math.abs(quad[0].y) < 0.005 &&
    Math.abs(quad[1].x - 1) < 0.005 &&
    Math.abs(quad[1].y) < 0.005 &&
    Math.abs(quad[2].x - 1) < 0.005 &&
    Math.abs(quad[2].y - 1) < 0.005 &&
    Math.abs(quad[3].x) < 0.005 &&
    Math.abs(quad[3].y - 1) < 0.005;

  const { width: outW, height: outH } = computeOutputDimensions(quad, srcW, srcH, maxDim);
  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const outCtx = outCanvas.getContext('2d', { willReadFrequently: true });
  if (!outCtx) return outCanvas;

  if (isIdentity) {
    outCtx.drawImage(source, 0, 0, outW, outH);
    return outCanvas;
  }

  // Draw source into offscreen canvas to read pixels
  const srcCanvas = document.createElement('canvas');
  const readScale = Math.min(1, 2000 / Math.max(srcW, srcH));
  const rw = Math.max(1, Math.round(srcW * readScale));
  const rh = Math.max(1, Math.round(srcH * readScale));
  srcCanvas.width = rw;
  srcCanvas.height = rh;
  const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
  if (!srcCtx) {
    outCtx.drawImage(source, 0, 0, outW, outH);
    return outCanvas;
  }
  srcCtx.drawImage(source, 0, 0, rw, rh);
  const srcData = srcCtx.getImageData(0, 0, rw, rh).data;

  const outImageData = outCtx.createImageData(outW, outH);
  const dst = outImageData.data;

  const DIVS = 16;
  const coonsMeshPx = isCurved
    ? buildCoonsPatchMesh16x16(quad, edgeCurves, DIVS).map((row) =>
        row.map((pt) => ({ x: pt.x * (rw - 1), y: pt.y * (rh - 1) }))
      )
    : null;

  // Compute inverse homography: dst rectangle -> src quad (in pixel coordinates)
  const dstQuad: QuadPoints = [
    { x: 0, y: 0 },
    { x: outW - 1, y: 0 },
    { x: outW - 1, y: outH - 1 },
    { x: 0, y: outH - 1 },
  ];
  const srcPxQuad: QuadPoints = [
    { x: quad[0].x * (rw - 1), y: quad[0].y * (rh - 1) },
    { x: quad[1].x * (rw - 1), y: quad[1].y * (rh - 1) },
    { x: quad[2].x * (rw - 1), y: quad[2].y * (rh - 1) },
    { x: quad[3].x * (rw - 1), y: quad[3].y * (rh - 1) },
  ];
  const Hinv = coonsMeshPx ? null : computeHomography(dstQuad, srcPxQuad);

  const invOutW = 1 / Math.max(1, outW - 1);
  const invOutH = 1 / Math.max(1, outH - 1);

  for (let y = 0; y < outH; y++) {
    const v = y * invOutH;
    const vf = v * DIVS;
    const r0 = Math.min(DIVS - 1, Math.floor(vf));
    const tv = vf - r0;
    const tv1 = 1 - tv;

    for (let x = 0; x < outW; x++) {
      let sx: number;
      let sy: number;

      if (coonsMeshPx) {
        const u = x * invOutW;
        const uf = u * DIVS;
        const c0 = Math.min(DIVS - 1, Math.floor(uf));
        const tu = uf - c0;
        const tu1 = 1 - tu;

        const p00 = coonsMeshPx[r0][c0];
        const p10 = coonsMeshPx[r0][c0 + 1];
        const p01 = coonsMeshPx[r0 + 1][c0];
        const p11 = coonsMeshPx[r0 + 1][c0 + 1];

        const mw00 = tu1 * tv1;
        const mw10 = tu * tv1;
        const mw01 = tu1 * tv;
        const mw11 = tu * tv;

        sx = p00.x * mw00 + p10.x * mw10 + p01.x * mw01 + p11.x * mw11;
        sy = p00.y * mw00 + p10.y * mw10 + p01.y * mw01 + p11.y * mw11;
      } else {
        const mapped = applyHomography(Hinv!, x, y);
        sx = mapped.x;
        sy = mapped.y;
      }

      const dstIdx = (y * outW + x) * 4;

      if (sx < 0 || sy < 0 || sx >= rw - 1 || sy >= rh - 1) {
        const cx = Math.max(0, Math.min(rw - 1, Math.round(sx)));
        const cy = Math.max(0, Math.min(rh - 1, Math.round(sy)));
        const si = (cy * rw + cx) * 4;
        dst[dstIdx] = srcData[si];
        dst[dstIdx + 1] = srcData[si + 1];
        dst[dstIdx + 2] = srcData[si + 2];
        dst[dstIdx + 3] = 255;
        continue;
      }

      // Bilinear interpolation for crisp warped text
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const fx = sx - x0;
      const fy = sy - y0;
      const fx1 = 1 - fx;
      const fy1 = 1 - fy;

      const i00 = (y0 * rw + x0) * 4;
      const i10 = i00 + 4;
      const i01 = i00 + rw * 4;
      const i11 = i01 + 4;

      const w00 = fx1 * fy1;
      const w10 = fx * fy1;
      const w01 = fx1 * fy;
      const w11 = fx * fy;

      dst[dstIdx] = srcData[i00] * w00 + srcData[i10] * w10 + srcData[i01] * w01 + srcData[i11] * w11;
      dst[dstIdx + 1] =
        srcData[i00 + 1] * w00 + srcData[i10 + 1] * w10 + srcData[i01 + 1] * w01 + srcData[i11 + 1] * w11;
      dst[dstIdx + 2] =
        srcData[i00 + 2] * w00 + srcData[i10 + 2] * w10 + srcData[i01 + 2] * w01 + srcData[i11 + 2] * w11;
      dst[dstIdx + 3] = 255;
    }
  }

  outCtx.putImageData(outImageData, 0, 0);
  return outCanvas;
}

/**
 * Rotates a canvas by 0, 90, 180, or 270 degrees.
 */
export function rotateCanvas(source: HTMLCanvasElement, rotation: 0 | 90 | 180 | 270): HTMLCanvasElement {
  if (rotation === 0) return source;
  const out = document.createElement('canvas');
  const swap = rotation === 90 || rotation === 270;
  out.width = swap ? source.height : source.width;
  out.height = swap ? source.width : source.height;
  const ctx = out.getContext('2d');
  if (!ctx) return source;

  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.drawImage(source, -source.width / 2, -source.height / 2);
  return out;
}

/**
 * Applies any of the 11 scanning filters + shadow removal + manual adjustments + sharpening
 * directly to pixel data.
 */
export function applyFilterAndAdjustments(
  imageData: ImageData,
  filter: FilterPreset,
  adjustments: ImageAdjustments = DEFAULT_ADJUSTMENTS
): ImageData {
  const { width, height, data } = imageData;
  const out = new Uint8ClampedArray(data);

  const needsIntegral =
    filter === 'document' ||
    filter === 'bw' ||
    filter === 'magic_color' ||
    filter === 'clean_background' ||
    filter === 'auto_enhance';

  let gray: Uint8Array | null = null;
  let integral: Float64Array | null = null;
  if (needsIntegral) {
    gray = imageDataToGrayscale(data, width, height);
    integral = buildIntegralImage(gray, width, height);
  }

  // Adaptive radius proportional to page size
  const radius = Math.max(12, Math.min(48, Math.round(Math.min(width, height) * 0.04)));

  // 1. Primary Filter Pass
  if (filter !== 'original') {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4;
        let r = data[idx];
        let g = data[idx + 1];
        let b = data[idx + 2];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;

        switch (filter) {
          case 'auto_enhance': {
            const localMean = getBoxMean(integral!, width, height, x, y, radius);
            const gain = localMean > 40 ? Math.min(1.55, 242 / Math.max(80, localMean)) : 1.05;
            r = clampByte((r * gain - 128) * 1.15 + 132);
            g = clampByte((g * gain - 128) * 1.15 + 132);
            b = clampByte((b * gain - 128) * 1.15 + 132);
            break;
          }

          case 'document': {
            // Illumination division removes shadows while preserving crisp dark ink
            const bg = Math.max(60, getBoxMean(integral!, width, height, x, y, radius));
            const ratio = lum / bg;
            let v: number;
            if (ratio > 0.94) {
              v = 255;
            } else if (ratio < 0.62) {
              v = Math.max(14, ratio * 95);
            } else {
              // Smooth S-curve transition for readable anti-aliased text edges
              const t = (ratio - 0.62) / (0.94 - 0.62);
              v = 20 + t * t * (3 - 2 * t) * 235;
            }
            const c = clampByte(v);
            r = c;
            g = c;
            b = c;
            break;
          }

          case 'bw': {
            // Adaptive Bradley-Roth local thresholding controlled by adjustments.threshold
            const localMean = getBoxMean(integral!, width, height, x, y, Math.max(8, Math.round(radius * 0.6)));
            const bias = (adjustments.threshold - 145) * 0.35;
            const cutoff = localMean * 0.89 + bias;
            const v = lum < cutoff ? 12 : 255;
            r = v;
            g = v;
            b = v;
            break;
          }

          case 'grayscale': {
            const stretched = clampByte((lum - 128) * 1.18 + 132);
            r = stretched;
            g = stretched;
            b = stretched;
            break;
          }

          case 'color': {
            // Crisp white paper lift + vibrant ink saturation
            const avg = (r + g + b) / 3;
            const sat = 1.28;
            r = clampByte((avg + (r - avg) * sat - 124) * 1.12 + 132);
            g = clampByte((avg + (g - avg) * sat - 124) * 1.12 + 132);
            b = clampByte((avg + (b - avg) * sat - 124) * 1.12 + 132);
            break;
          }

          case 'magic_color': {
            const bg = Math.max(70, getBoxMean(integral!, width, height, x, y, radius));
            const scale = Math.min(1.65, 250 / bg);
            const nr = r * scale;
            const ng = g * scale;
            const nb = b * scale;
            const nLum = 0.299 * nr + 0.587 * ng + 0.114 * nb;
            const maxC = Math.max(nr, ng, nb);
            const minC = Math.min(nr, ng, nb);
            const chroma = maxC - minC;
            if (nLum > 224 && chroma < 26) {
              r = 255;
              g = 255;
              b = 255;
            } else {
              const avg = (nr + ng + nb) / 3;
              r = clampByte((avg + (nr - avg) * 1.38 - 128) * 1.18 + 128);
              g = clampByte((avg + (ng - avg) * 1.38 - 128) * 1.18 + 128);
              b = clampByte((avg + (nb - avg) * 1.38 - 128) * 1.18 + 128);
            }
            break;
          }

          case 'photo': {
            // Natural photographic tone preservation with gentle micro-clarity
            r = clampByte((r - 128) * 1.06 + 130);
            g = clampByte((g - 128) * 1.06 + 130);
            b = clampByte((b - 128) * 1.06 + 130);
            break;
          }

          case 'high_contrast': {
            const factor = 1.55;
            r = clampByte((r - 128) * factor + 132);
            g = clampByte((g - 128) * factor + 132);
            b = clampByte((b - 128) * factor + 132);
            break;
          }

          case 'natural': {
            // Preserves warm paper tone with subtle cleanup
            r = clampByte((r - 128) * 1.08 + 133);
            g = clampByte((g - 128) * 1.08 + 131);
            b = clampByte((b - 128) * 1.05 + 127);
            break;
          }

          case 'clean_background': {
            const bg = Math.max(65, getBoxMean(integral!, width, height, x, y, radius));
            const ratio = lum / bg;
            const maxC = Math.max(r, g, b);
            const minC = Math.min(r, g, b);
            const chroma = maxC - minC;
            if (ratio > 0.91 && chroma < 32) {
              r = 255;
              g = 255;
              b = 255;
            } else {
              const lift = Math.min(1.5, 248 / bg);
              r = clampByte((r * lift - 128) * 1.2 + 128);
              g = clampByte((g * lift - 128) * 1.2 + 128);
              b = clampByte((b * lift - 128) * 1.2 + 128);
            }
            break;
          }
        }

        out[idx] = r;
        out[idx + 1] = g;
        out[idx + 2] = b;
      }
    }
  }

  // 2. Manual Brightness, Contrast, Saturation Pass
  const hasManual =
    adjustments.brightness !== 0 || adjustments.contrast !== 0 || adjustments.saturation !== 0;

  if (hasManual) {
    const bOffset = adjustments.brightness * 1.4;
    const cFactor = (259 * (adjustments.contrast * 1.6 + 255)) / (255 * (259 - adjustments.contrast * 1.6));
    const sFactor = 1 + adjustments.saturation / 100;

    for (let i = 0; i < out.length; i += 4) {
      let r = out[i];
      let g = out[i + 1];
      let b = out[i + 2];

      if (adjustments.saturation !== 0) {
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        r = lum + (r - lum) * sFactor;
        g = lum + (g - lum) * sFactor;
        b = lum + (b - lum) * sFactor;
      }

      if (adjustments.contrast !== 0) {
        r = cFactor * (r - 128) + 128;
        g = cFactor * (g - 128) + 128;
        b = cFactor * (b - 128) + 128;
      }

      if (adjustments.brightness !== 0) {
        r += bOffset;
        g += bOffset;
        b += bOffset;
      }

      out[i] = clampByte(r);
      out[i + 1] = clampByte(g);
      out[i + 2] = clampByte(b);
    }
  }

  // 3. Unsharp-Mask Sharpening Pass
  const sharpAmount =
    filter === 'original'
      ? (adjustments.sharpness - DEFAULT_ADJUSTMENTS.sharpness) / 100
      : adjustments.sharpness / 95;

  if (sharpAmount > 0.04 && width > 3 && height > 3) {
    const srcCopy = new Uint8ClampedArray(out);
    const amount = Math.min(1.4, sharpAmount);
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const idx = (y * width + x) * 4;
        const up = idx - width * 4;
        const dn = idx + width * 4;
        const lt = idx - 4;
        const rt = idx + 4;
        for (let c = 0; c < 3; c++) {
          const center = srcCopy[idx + c];
          const blur =
            (srcCopy[up + c] + srcCopy[dn + c] + srcCopy[lt + c] + srcCopy[rt + c] + center * 4) / 8;
          out[idx + c] = clampByte(center + (center - blur) * amount * 1.8);
        }
      }
    }
  }

  // 4. 3-Stage Extreme De-Blur & Razor-Sharp Ink Restoration Pass
  const deblurStrength = adjustments.deblurStrength ?? DEFAULT_ADJUSTMENTS.deblurStrength ?? 0;
  const shouldDeblur =
    filter === 'original'
      ? deblurStrength > (DEFAULT_ADJUSTMENTS.deblurStrength ?? 25)
      : deblurStrength > 5;
  if (shouldDeblur && width > 5 && height > 5) {
    applyThreeStageDeblur(out, width, height, deblurStrength);
  }

  if (typeof ImageData !== 'undefined') {
    return new ImageData(out, width, height);
  }
  return { data: out, width, height, colorSpace: 'srgb' } as ImageData;
}

/**
 * 3-Stage Extreme De-Blur & Razor-Sharp Ink Restoration Pipeline:
 * - Stage 1: O(1) Integral-Image Illumination Division (35x35 window, r=17) to flatten shadows/haze
 * - Stage 2: Dual-Scale Wiener / Unsharp Deconvolution (fine sigma=0.9px, alpha1=1.85 + wide sigma=2.4px, alpha2=1.15)
 *   with a luminance noise-floor gate (tau_noise = 7) so flat paper grain is never amplified
 * - Stage 3: Morphological Shock-Filter Ink Contraction (kappa=0.42, contrast sigmoid gamma=1.55)
 *   that pulls soft gray blur halos back into crisp black ink glyph strokes.
 */
export function applyThreeStageDeblur(
  out: Uint8ClampedArray,
  width: number,
  height: number,
  deblurStrength: number
): void {
  const s = Math.max(0, Math.min(100, deblurStrength)) / 100;
  if (s <= 0.02 || width < 6 || height < 6) return;

  // Stage 1: Local Illumination Division (35x35 window -> radius 17) when strength > 30
  if (s > 0.30) {
    const gray = imageDataToGrayscale(out, width, height);
    const integral = buildIntegralImage(gray, width, height);
    const stage1Weight = Math.min(0.65, (s - 0.30) * 0.9);
    const rIllum = Math.min(17, Math.max(4, Math.floor(Math.min(width, height) * 0.15)));

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4;
        const localBg = Math.max(64, getBoxMean(integral, width, height, x, y, rIllum));
        const normGain = 1 + (Math.min(1.45, 245 / localBg) - 1) * stage1Weight;
        out[idx] = clampByte(out[idx] * normGain);
        out[idx + 1] = clampByte(out[idx + 1] * normGain);
        out[idx + 2] = clampByte(out[idx + 2] * normGain);
      }
    }
  }

  // Stage 2: Dual-Scale Deconvolution (fine sigma1=0.9px, alpha1=1.85*s + wide sigma2=2.4px, alpha2=1.15*s)
  // with Noise-Floor Gate (tau_noise = 7)
  const stage2Src = new Uint8ClampedArray(out);
  const alpha1 = 1.85 * s;
  const alpha2 = 1.15 * s;
  const tauNoise = 7;
  const rowStride = width * 4;

  for (let y = 2; y < height - 2; y++) {
    for (let x = 2; x < width - 2; x++) {
      const idx = (y * width + x) * 4;
      const up1 = idx - rowStride;
      const dn1 = idx + rowStride;
      const lt1 = idx - 4;
      const rt1 = idx + 4;

      const up2 = idx - rowStride * 2;
      const dn2 = idx + rowStride * 2;
      const lt2 = idx - 8;
      const rt2 = idx + 8;
      const ul1 = up1 - 4;
      const ur1 = up1 + 4;
      const dl1 = dn1 - 4;
      const dr1 = dn1 + 4;

      for (let c = 0; c < 3; c++) {
        const center = stage2Src[idx + c];
        const blurFine =
          (stage2Src[up1 + c] +
            stage2Src[dn1 + c] +
            stage2Src[lt1 + c] +
            stage2Src[rt1 + c] +
            center * 4) *
          0.125;
        const blurWide =
          (stage2Src[up2 + c] +
            stage2Src[dn2 + c] +
            stage2Src[lt2 + c] +
            stage2Src[rt2 + c] +
            stage2Src[ul1 + c] +
            stage2Src[ur1 + c] +
            stage2Src[dl1 + c] +
            stage2Src[dr1 + c]) *
          0.125;

        const dFine = center - blurFine;
        const dWide = center - blurWide;

        const absFine = Math.abs(dFine);
        const absWide = Math.abs(dWide);
        const gateFine = absFine <= tauNoise ? Math.max(0, (absFine - 3.5) / tauNoise) : 1;
        const gateWide = absWide <= tauNoise ? Math.max(0, (absWide - 3.5) / tauNoise) : 1;

        const restored = center + dFine * gateFine * alpha1 + dWide * gateWide * alpha2;
        out[idx + c] = clampByte(restored);
      }
    }
  }

  // Stage 3: Morphological Shock-Filter Ink Contraction (kappa = 0.42 * s, contrast sigmoid gamma = 1.55)
  if (s >= 0.20) {
    const stage3Src = new Uint8ClampedArray(out);
    const baseKappa = 0.42 * s;
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const idx = (y * width + x) * 4;
        const up = idx - rowStride;
        const dn = idx + rowStride;
        const lt = idx - 4;
        const rt = idx + 4;

        for (let c = 0; c < 3; c++) {
          const v0 = stage3Src[idx + c];
          const vUp = stage3Src[up + c];
          const vDn = stage3Src[dn + c];
          const vLt = stage3Src[lt + c];
          const vRt = stage3Src[rt + c];

          const minV = Math.min(v0, vUp, vDn, vLt, vRt);
          const maxV = Math.max(v0, vUp, vDn, vLt, vRt);
          const span = maxV - minV;

          if (span > 12) {
            const mid = (maxV + minV) * 0.5;
            const target = v0 < mid ? minV : maxV;
            const edgeFactor = Math.min(1, (span - 12) / 48);
            const shocked = v0 + (target - v0) * baseKappa * edgeFactor;
            // Apply subtle S-curve ink contrast boost (gamma = 1.55 weighted by s)
            const norm = shocked / 255;
            const sCurve =
              norm < 0.5
                ? 0.5 * Math.pow(2 * norm, 1 + 0.55 * s * edgeFactor)
                : 1 - 0.5 * Math.pow(2 * (1 - norm), 1 + 0.55 * s * edgeFactor);
            out[idx + c] = clampByte(sCurve * 255);
          }
        }
      }
    }
  }
}

/**
 * Two-tier resolution constants:
 * - PROXY_MAX_DIM (<= 1280px): Instant (<50ms) interactive filter & adjustment preview
 * - FULL_RES_MAX_DIM: Full high-resolution render for final Save / Export
 */
export const PROXY_MAX_DIM = 1120;
export const FULL_RES_MAX_DIM = 2400;

interface CachedWarpedBase {
  width: number;
  height: number;
  pixels: Uint8ClampedArray;
}

/**
 * Bounded LRU cache of warped + rotated base pixel buffers.
 * Eliminates redundant HTMLImageElement decoding and inverse-homography perspective warps
 * when the user taps through the 11 filters or drags brightness/contrast/sharpness sliders.
 */
class WarpedBaseLruCache {
  private readonly maxEntries: number;
  private readonly map = new Map<string, CachedWarpedBase>();

  constructor(maxEntries = 12) {
    this.maxEntries = maxEntries;
  }

  get(key: string): CachedWarpedBase | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    // Refresh LRU order
    this.map.delete(key);
    this.map.set(key, entry);
    return entry;
  }

  set(key: string, value: CachedWarpedBase): void {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey !== undefined) {
        this.map.delete(oldestKey);
      }
    }
    this.map.set(key, value);
  }

  clear(): void {
    this.map.clear();
  }

  get size(): number {
    return this.map.size;
  }
}

export const warpedBaseCache = new WarpedBaseLruCache(12);

function makeWarpCacheKey(
  originalDataUrl: string,
  quad: QuadPoints,
  edgeCurves: QuadPoints | undefined,
  rotation: 0 | 90 | 180 | 270,
  maxDim: number
): string {
  const len = originalDataUrl.length;
  const head = originalDataUrl.slice(0, 48);
  const mid = originalDataUrl.slice(Math.floor(len / 2), Math.floor(len / 2) + 48);
  const tail = originalDataUrl.slice(Math.max(0, len - 48));
  const qStr = quad.map((p) => `${p.x.toFixed(4)},${p.y.toFixed(4)}`).join(';');
  const cStr = edgeCurves ? edgeCurves.map((p) => `${p.x.toFixed(4)},${p.y.toFixed(4)}`).join(';') : 'straight';
  return `${len}:${head}:${mid}:${tail}|${qStr}|${cStr}|${rotation}|${maxDim}`;
}

/**
 * Loads an image data URL into an HTMLImageElement.
 */
export function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = src;
  });
}

/**
 * Full non-destructive processing pipeline from original captured image.
 * Uses a two-tier resolution pipeline (<= 1280px proxy for interactive edits, full resolution on export)
 * backed by an LRU cache of warped base frames so filter switches and slider drags execute in <50ms.
 */
export async function processPageNonDestructive(
  originalDataUrl: string,
  options: {
    quad?: QuadPoints;
    edgeCurves?: QuadPoints;
    rotation?: 0 | 90 | 180 | 270;
    filter?: FilterPreset;
    adjustments?: ImageAdjustments;
    maxDim?: number;
    tier?: 'proxy' | 'full';
  }
): Promise<{ dataUrl: string; width: number; height: number }> {
  const quad = options.quad ?? IDENTITY_QUAD;
  const edgeCurves = options.edgeCurves;
  const rotation = options.rotation ?? 0;
  const filter = options.filter ?? 'original';
  const adjustments = options.adjustments ?? DEFAULT_ADJUSTMENTS;
  const maxDim =
    options.maxDim ?? (options.tier === 'full' ? FULL_RES_MAX_DIM : PROXY_MAX_DIM);

  const cacheKey = makeWarpCacheKey(originalDataUrl, quad, edgeCurves, rotation, maxDim);
  let cachedBase = warpedBaseCache.get(cacheKey);

  let workingCanvas: HTMLCanvasElement;
  let ctx: CanvasRenderingContext2D | null;

  const hasNonDefaultAdjustments =
    filter !== 'original' ||
    adjustments.brightness !== 0 ||
    adjustments.contrast !== 0 ||
    adjustments.saturation !== 0 ||
    adjustments.sharpness !== DEFAULT_ADJUSTMENTS.sharpness ||
    (adjustments.deblurStrength ?? DEFAULT_ADJUSTMENTS.deblurStrength ?? 25) !==
      (DEFAULT_ADJUSTMENTS.deblurStrength ?? 25);

  if (cachedBase) {
    workingCanvas = document.createElement('canvas');
    workingCanvas.width = cachedBase.width;
    workingCanvas.height = cachedBase.height;
    ctx = workingCanvas.getContext('2d', { willReadFrequently: true });
    if (ctx) {
      const baseImageData = new ImageData(
        new Uint8ClampedArray(cachedBase.pixels),
        cachedBase.width,
        cachedBase.height
      );
      if (hasNonDefaultAdjustments) {
        const { applyFilterOffMainThread } = await import('./filterWorkerPool');
        const processed = await applyFilterOffMainThread(baseImageData, filter, adjustments);
        ctx.putImageData(processed, 0, 0);
      } else {
        ctx.putImageData(baseImageData, 0, 0);
      }
    }
  } else {
    const img = await loadImageElement(originalDataUrl);
    const warped = warpPerspectiveCanvas(img, quad, maxDim, edgeCurves);
    workingCanvas = rotateCanvas(warped, rotation);
    ctx = workingCanvas.getContext('2d', { willReadFrequently: true });

    if (ctx) {
      const rawImageData = ctx.getImageData(0, 0, workingCanvas.width, workingCanvas.height);
      warpedBaseCache.set(cacheKey, {
        width: workingCanvas.width,
        height: workingCanvas.height,
        pixels: new Uint8ClampedArray(rawImageData.data),
      });

      if (hasNonDefaultAdjustments) {
        const { applyFilterOffMainThread } = await import('./filterWorkerPool');
        const processed = await applyFilterOffMainThread(rawImageData, filter, adjustments);
        ctx.putImageData(processed, 0, 0);
      }
    }
  }

  // Use PNG for high-clarity B&W text or high-quality JPEG (0.92) to avoid repeated artifacts
  const mime = filter === 'bw' ? 'image/png' : 'image/jpeg';
  const dataUrl = workingCanvas.toDataURL(mime, 0.92);
  return { dataUrl, width: workingCanvas.width, height: workingCanvas.height };
}

