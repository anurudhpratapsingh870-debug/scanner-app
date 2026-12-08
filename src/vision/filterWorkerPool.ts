import { DEFAULT_ADJUSTMENTS, type FilterPreset, type ImageAdjustments } from '../types/document';
import { applyFilterAndAdjustments } from './imageProcessor';

/**
 * Background Web Worker + OffscreenCanvas / Transferable ArrayBuffer pixel processor.
 * Moves heavy integral-image shadow removal, adaptive thresholding, and unsharp-mask
 * sharpening off the UI main thread so 50-100 page batches and rapid slider drags never freeze.
 */
const WORKER_SCRIPT = `
function clampByte(v) {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function imageDataToGrayscale(data, width, height) {
  const gray = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    gray[i] = Math.round(0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]);
  }
  return gray;
}

function buildIntegralImage(gray, width, height) {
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

function getBoxMean(integral, width, height, cx, cy, radius) {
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

self.onmessage = function(e) {
  const { jobId, buffer, width, height, filter, adjustments } = e.data;
  const data = new Uint8ClampedArray(buffer);
  const out = new Uint8ClampedArray(data);

  const needsIntegral =
    filter === 'document' ||
    filter === 'bw' ||
    filter === 'magic_color' ||
    filter === 'clean_background' ||
    filter === 'auto_enhance';

  let integral = null;
  if (needsIntegral) {
    const gray = imageDataToGrayscale(data, width, height);
    integral = buildIntegralImage(gray, width, height);
  }

  const radius = Math.max(12, Math.min(48, Math.round(Math.min(width, height) * 0.04)));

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
            const localMean = getBoxMean(integral, width, height, x, y, radius);
            const gain = localMean > 40 ? Math.min(1.55, 242 / Math.max(80, localMean)) : 1.05;
            r = clampByte((r * gain - 128) * 1.15 + 132);
            g = clampByte((g * gain - 128) * 1.15 + 132);
            b = clampByte((b * gain - 128) * 1.15 + 132);
            break;
          }
          case 'document': {
            const bg = Math.max(60, getBoxMean(integral, width, height, x, y, radius));
            const ratio = lum / bg;
            let v;
            if (ratio > 0.94) v = 255;
            else if (ratio < 0.62) v = Math.max(14, ratio * 95);
            else {
              const t = (ratio - 0.62) / (0.94 - 0.62);
              v = 20 + t * t * (3 - 2 * t) * 235;
            }
            const c = clampByte(v);
            r = c; g = c; b = c;
            break;
          }
          case 'bw': {
            const localMean = getBoxMean(integral, width, height, x, y, Math.max(8, Math.round(radius * 0.6)));
            const bias = (adjustments.threshold - 145) * 0.35;
            const cutoff = localMean * 0.89 + bias;
            const v = lum < cutoff ? 12 : 255;
            r = v; g = v; b = v;
            break;
          }
          case 'grayscale': {
            const stretched = clampByte((lum - 128) * 1.18 + 132);
            r = stretched; g = stretched; b = stretched;
            break;
          }
          case 'color': {
            const avg = (r + g + b) / 3;
            const sat = 1.28;
            r = clampByte((avg + (r - avg) * sat - 124) * 1.12 + 132);
            g = clampByte((avg + (g - avg) * sat - 124) * 1.12 + 132);
            b = clampByte((avg + (b - avg) * sat - 124) * 1.12 + 132);
            break;
          }
          case 'magic_color': {
            const bg = Math.max(70, getBoxMean(integral, width, height, x, y, radius));
            const scale = Math.min(1.65, 250 / bg);
            const nr = r * scale;
            const ng = g * scale;
            const nb = b * scale;
            const nLum = 0.299 * nr + 0.587 * ng + 0.114 * nb;
            const chroma = Math.max(nr, ng, nb) - Math.min(nr, ng, nb);
            if (nLum > 224 && chroma < 26) {
              r = 255; g = 255; b = 255;
            } else {
              const avg = (nr + ng + nb) / 3;
              r = clampByte((avg + (nr - avg) * 1.38 - 128) * 1.18 + 128);
              g = clampByte((avg + (ng - avg) * 1.38 - 128) * 1.18 + 128);
              b = clampByte((avg + (nb - avg) * 1.38 - 128) * 1.18 + 128);
            }
            break;
          }
          case 'photo': {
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
            r = clampByte((r - 128) * 1.08 + 133);
            g = clampByte((g - 128) * 1.08 + 131);
            b = clampByte((b - 128) * 1.05 + 127);
            break;
          }
          case 'clean_background': {
            const bg = Math.max(65, getBoxMean(integral, width, height, x, y, radius));
            const ratio = lum / bg;
            const chroma = Math.max(r, g, b) - Math.min(r, g, b);
            if (ratio > 0.91 && chroma < 32) {
              r = 255; g = 255; b = 255;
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

  const hasManual = adjustments.brightness !== 0 || adjustments.contrast !== 0 || adjustments.saturation !== 0;
  if (hasManual) {
    const bOffset = adjustments.brightness * 1.4;
    const cFactor = (259 * (adjustments.contrast * 1.6 + 255)) / (255 * (259 - adjustments.contrast * 1.6));
    const sFactor = 1 + adjustments.saturation / 100;
    for (let i = 0; i < out.length; i += 4) {
      let r = out[i], g = out[i + 1], b = out[i + 2];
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
        r += bOffset; g += bOffset; b += bOffset;
      }
      out[i] = clampByte(r);
      out[i + 1] = clampByte(g);
      out[i + 2] = clampByte(b);
    }
  }

  const sharpAmount = filter === 'original' ? (adjustments.sharpness - 15) / 100 : adjustments.sharpness / 95;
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
          const blur = (srcCopy[up + c] + srcCopy[dn + c] + srcCopy[lt + c] + srcCopy[rt + c] + center * 4) / 8;
          out[idx + c] = clampByte(center + (center - blur) * amount * 1.8);
        }
      }
    }
  }

  // 3-Stage Extreme De-Blur & Razor-Sharp Ink Restoration Pass
  const deblurStrength = typeof adjustments.deblurStrength === 'number' ? adjustments.deblurStrength : 25;
  const shouldDeblur = filter === 'original' ? deblurStrength > 25 : deblurStrength > 5;
  if (shouldDeblur && width > 5 && height > 5) {
    const s = Math.max(0, Math.min(100, deblurStrength)) / 100;
    // Stage 1: Illumination normalization (35x35 box -> radius 17)
    if (s > 0.30) {
      const g2 = imageDataToGrayscale(out, width, height);
      const int2 = buildIntegralImage(g2, width, height);
      const stage1Weight = Math.min(0.65, (s - 0.30) * 0.9);
      const rIllum = Math.min(17, Math.max(4, Math.floor(Math.min(width, height) * 0.15)));
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const idx = (y * width + x) * 4;
          const localBg = Math.max(64, getBoxMean(int2, width, height, x, y, rIllum));
          const normGain = 1 + (Math.min(1.45, 245 / localBg) - 1) * stage1Weight;
          out[idx] = clampByte(out[idx] * normGain);
          out[idx + 1] = clampByte(out[idx + 1] * normGain);
          out[idx + 2] = clampByte(out[idx + 2] * normGain);
        }
      }
    }

    // Stage 2: Dual-Scale Deconvolution with Noise-Floor Gate (tau = 7)
    const stage2Src = new Uint8ClampedArray(out);
    const alpha1 = 1.85 * s;
    const alpha2 = 1.15 * s;
    const tauNoise = 7;
    const rowStride = width * 4;
    for (let y = 2; y < height - 2; y++) {
      for (let x = 2; x < width - 2; x++) {
        const idx = (y * width + x) * 4;
        const up1 = idx - rowStride, dn1 = idx + rowStride, lt1 = idx - 4, rt1 = idx + 4;
        const up2 = idx - rowStride * 2, dn2 = idx + rowStride * 2, lt2 = idx - 8, rt2 = idx + 8;
        const ul1 = up1 - 4, ur1 = up1 + 4, dl1 = dn1 - 4, dr1 = dn1 + 4;
        for (let c = 0; c < 3; c++) {
          const center = stage2Src[idx + c];
          const blurFine = (stage2Src[up1 + c] + stage2Src[dn1 + c] + stage2Src[lt1 + c] + stage2Src[rt1 + c] + center * 4) * 0.125;
          const blurWide = (stage2Src[up2 + c] + stage2Src[dn2 + c] + stage2Src[lt2 + c] + stage2Src[rt2 + c] + stage2Src[ul1 + c] + stage2Src[ur1 + c] + stage2Src[dl1 + c] + stage2Src[dr1 + c]) * 0.125;
          const dFine = center - blurFine;
          const dWide = center - blurWide;
          const absFine = Math.abs(dFine);
          const absWide = Math.abs(dWide);
          const gateFine = absFine <= tauNoise ? Math.max(0, (absFine - 3.5) / tauNoise) : 1;
          const gateWide = absWide <= tauNoise ? Math.max(0, (absWide - 3.5) / tauNoise) : 1;
          out[idx + c] = clampByte(center + dFine * gateFine * alpha1 + dWide * gateWide * alpha2);
        }
      }
    }

    // Stage 3: Morphological Shock-Filter Ink Contraction (kappa = 0.42 * s, gamma = 1.55)
    if (s >= 0.20) {
      const stage3Src = new Uint8ClampedArray(out);
      const baseKappa = 0.42 * s;
      for (let y = 1; y < height - 1; y++) {
        for (let x = 1; x < width - 1; x++) {
          const idx = (y * width + x) * 4;
          const up = idx - rowStride, dn = idx + rowStride, lt = idx - 4, rt = idx + 4;
          for (let c = 0; c < 3; c++) {
            const v0 = stage3Src[idx + c];
            const vUp = stage3Src[up + c], vDn = stage3Src[dn + c], vLt = stage3Src[lt + c], vRt = stage3Src[rt + c];
            const minV = Math.min(v0, vUp, vDn, vLt, vRt);
            const maxV = Math.max(v0, vUp, vDn, vLt, vRt);
            const span = maxV - minV;
            if (span > 12) {
              const mid = (maxV + minV) * 0.5;
              const target = v0 < mid ? minV : maxV;
              const edgeFactor = Math.min(1, (span - 12) / 48);
              const shocked = v0 + (target - v0) * baseKappa * edgeFactor;
              const norm = shocked / 255;
              const sCurve = norm < 0.5
                ? 0.5 * Math.pow(2 * norm, 1 + 0.55 * s * edgeFactor)
                : 1 - 0.5 * Math.pow(2 * (1 - norm), 1 + 0.55 * s * edgeFactor);
              out[idx + c] = clampByte(sCurve * 255);
            }
          }
        }
      }
    }
  }

  self.postMessage({ jobId, buffer: out.buffer, width, height }, [out.buffer]);
};
`;

let sharedWorker: Worker | null = null;
let nextJobId = 1;
const pendingJobs = new Map<
  number,
  {
    resolve: (img: ImageData) => void;
    reject: (err: unknown) => void;
  }
>();

function getOrInitWorker(): Worker | null {
  if (typeof window === 'undefined' || typeof Worker === 'undefined' || typeof Blob === 'undefined') {
    return null;
  }
  if (sharedWorker) return sharedWorker;
  try {
    const blob = new Blob([WORKER_SCRIPT], { type: 'application/javascript' });
    const url = URL.createObjectURL(blob);
    const worker = new Worker(url);
    worker.onmessage = (e: MessageEvent<{ jobId: number; buffer: ArrayBuffer; width: number; height: number }>) => {
      const { jobId, buffer, width, height } = e.data;
      const pending = pendingJobs.get(jobId);
      if (pending) {
        pendingJobs.delete(jobId);
        pending.resolve(new ImageData(new Uint8ClampedArray(buffer), width, height));
      }
    };
    worker.onerror = (err) => {
      for (const [, pending] of pendingJobs) {
        pending.reject(err);
      }
      pendingJobs.clear();
    };
    sharedWorker = worker;
    return sharedWorker;
  } catch {
    return null;
  }
}

/**
 * Executes `applyFilterAndAdjustments` inside a dedicated background Web Worker when available,
 * transferring the pixel ArrayBuffer with zero main-thread freeze. Falls back cleanly to
 * synchronous execution in Node.js unit tests or restricted environments.
 */
export async function applyFilterOffMainThread(
  imageData: ImageData,
  filter: FilterPreset,
  adjustments: ImageAdjustments = DEFAULT_ADJUSTMENTS
): Promise<ImageData> {
  const worker = getOrInitWorker();
  if (!worker) {
    return applyFilterAndAdjustments(imageData, filter, adjustments);
  }
  const jobId = nextJobId++;
  const copy = new Uint8ClampedArray(imageData.data);
  return new Promise<ImageData>((resolve) => {
    const timeout = window.setTimeout(() => {
      if (pendingJobs.has(jobId)) {
        pendingJobs.delete(jobId);
        resolve(applyFilterAndAdjustments(imageData, filter, adjustments));
      }
    }, 1500);

    pendingJobs.set(jobId, {
      resolve: (res) => {
        window.clearTimeout(timeout);
        resolve(res);
      },
      reject: () => {
        window.clearTimeout(timeout);
        resolve(applyFilterAndAdjustments(imageData, filter, adjustments));
      },
    });

    worker.postMessage(
      {
        jobId,
        buffer: copy.buffer,
        width: imageData.width,
        height: imageData.height,
        filter,
        adjustments,
      },
      [copy.buffer]
    );
  });
}
