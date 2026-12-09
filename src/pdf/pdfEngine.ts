import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import type {
  DocumentRecord,
  FilterPreset,
  PdfExportOptions,
  PdfPageSize,
  PdfQualityPreset,
  ScanPage,
} from '../types/document';
import { PROXY_MAX_DIM, processPageNonDestructive } from '../vision/imageProcessor';
import { extractStructuredOcrBlocks } from '../ocr/localIntelligence';

export interface PdfMetadataInfo {
  title: string;
  author: string;
  subject: string;
  creator: string;
  producer: string;
  pageCount: number;
  fileSizeBytes: number;
  pageSizes: { page: number; widthPt: number; heightPt: number }[];
  creationDate?: string;
}

const PAGE_SIZES_PT: Record<Exclude<PdfPageSize, 'auto' | 'Custom'>, [number, number]> = {
  A4: [595.28, 841.89],
  A3: [841.89, 1190.55],
  Letter: [612, 792],
  Legal: [612, 1008],
};

// Precomputed CRC-32 table for standards-compliant 1-bit monochrome PNG encoding
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32Bytes(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  out[4] = type.charCodeAt(0);
  out[5] = type.charCodeAt(1);
  out[6] = type.charCodeAt(2);
  out[7] = type.charCodeAt(3);
  out.set(data, 8);
  const crc = crc32Bytes(out.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc, false);
  return out;
}

async function zlibDeflate(input: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    const cs = new CompressionStream('deflate');
    const writer = cs.writable.getWriter();
    const reader = cs.readable.getReader();

    // Start writing & closing concurrently while draining readable to prevent
    // Chromium TransformStream backpressure deadlocks on large (>64 KB) bitmaps.
    const writePromise = writer
      .write(new Uint8Array(input.buffer, input.byteOffset, input.byteLength) as unknown as BufferSource)
      .then(() => writer.close());

    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
    await writePromise;

    const merged = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }
    return merged;
  } catch {
    return null;
  }
}

/**
 * Encodes a binary monochrome scan (0 = black ink, 1 = white paper) into a genuine
 * 1-bit grayscale PNG (bit depth = 1, color type = 0, FlateDecode).
 * Produces 40-80% smaller PDF pages than RGB JPEG for B&W text scans with zero ringing artifacts.
 */
export async function encodeMonochromePng(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  threshold = 180
): Promise<Uint8Array | null> {
  const rowBytes = Math.ceil(width / 8);
  const rawScanlines = new Uint8Array((rowBytes + 1) * height);

  for (let y = 0; y < height; y++) {
    const dstRow = y * (rowBytes + 1);
    rawScanlines[dstRow] = 0; // PNG filter type 0 (None)
    const srcRow = y * width * 4;
    for (let x = 0; x < width; x++) {
      const p = srcRow + x * 4;
      const lum = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
      if (lum >= threshold) {
        rawScanlines[dstRow + 1 + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  }

  const compressed = await zlibDeflate(rawScanlines);
  if (!compressed) return null;

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 1; // 1-bit per pixel
  ihdr[9] = 0; // Grayscale
  ihdr[10] = 0; // Deflate compression
  ihdr[11] = 0; // Adaptive filtering
  ihdr[12] = 0; // No interlace

  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdrChunk = makePngChunk('IHDR', ihdr);
  const idatChunk = makePngChunk('IDAT', compressed);
  const iendChunk = makePngChunk('IEND', new Uint8Array(0));

  const png = new Uint8Array(
    signature.length + ihdrChunk.length + idatChunk.length + iendChunk.length
  );
  let pos = 0;
  png.set(signature, pos);
  pos += signature.length;
  png.set(ihdrChunk, pos);
  pos += ihdrChunk.length;
  png.set(idatChunk, pos);
  pos += idatChunk.length;
  png.set(iendChunk, pos);
  return png;
}

/**
 * Inspects pixel chroma and tonal distribution to decide whether a page is pure B&W text
 * (eligible for lossless 1-bit PNG compression) or clean-margin document grayscale/color.
 */
export function analyzePageEncodeProfile(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  filterHint?: FilterPreset
): { isBilevelText: boolean; isNearMonochrome: boolean } {
  if (filterHint === 'bw') {
    return { isBilevelText: true, isNearMonochrome: true };
  }
  const totalPixels = width * height;
  if (totalPixels === 0) return { isBilevelText: false, isNearMonochrome: false };
  const stride = Math.max(1, Math.floor(totalPixels / 12000));
  let sampled = 0;
  let colorful = 0;
  let midtones = 0;

  for (let i = 0; i < totalPixels; i += stride) {
    const p = i * 4;
    const r = rgba[p];
    const g = rgba[p + 1];
    const b = rgba[p + 2];
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const chroma = maxC - minC;
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    if (chroma > 22) colorful++;
    if (lum > 72 && lum < 218) midtones++;
    sampled++;
  }

  const colorRatio = colorful / Math.max(1, sampled);
  const midtoneRatio = midtones / Math.max(1, sampled);
  const isNearMonochrome = colorRatio < 0.015;
  const isBilevelText = isNearMonochrome && midtoneRatio < 0.065;
  return { isBilevelText, isNearMonochrome };
}

/**
 * Parses a human page range string such as "1-3, 5, 7-8" into sorted unique 0-based page indices.
 */
export function parsePageRanges(rangeStr: string, maxPages: number): number[] {
  if (maxPages <= 0) return [];
  const trimmed = rangeStr.trim();
  if (!trimmed) return [];

  const result = new Set<number>();
  const parts = trimmed.split(',');

  for (const part of parts) {
    const token = part.trim();
    if (!token) continue;
    if (token.includes('-')) {
      const [startRaw, endRaw] = token.split('-').map((s) => Number.parseInt(s.trim(), 10));
      if (!Number.isFinite(startRaw) || !Number.isFinite(endRaw)) continue;
      const start = Math.max(1, Math.min(startRaw, endRaw));
      const end = Math.min(maxPages, Math.max(startRaw, endRaw));
      for (let p = start; p <= end; p++) {
        result.add(p - 1);
      }
    } else {
      const num = Number.parseInt(token, 10);
      if (Number.isFinite(num) && num >= 1 && num <= maxPages) {
        result.add(num - 1);
      }
    }
  }

  return Array.from(result).sort((a, b) => a - b);
}

export function getCompressionSpec(
  preset: PdfQualityPreset,
  customQuality?: number
): { maxDim: number; jpegQuality: number } {
  switch (preset) {
    case 'low':
      return { maxDim: 1050, jpegQuality: 0.52 };
    case 'balanced':
      return { maxDim: 1450, jpegQuality: 0.76 };
    case 'high':
      return { maxDim: 1950, jpegQuality: 0.89 };
    case 'original':
      return { maxDim: 2600, jpegQuality: 0.95 };
    case 'custom':
      return { maxDim: 1600, jpegQuality: Math.max(0.25, Math.min(0.98, customQuality ?? 0.78)) };
  }
}

interface EncodedPageImage {
  format: 'png' | 'jpg';
  bytes: Uint8Array;
  width: number;
  height: number;
}

async function encodePageImageSmart(
  dataUrl: string,
  maxDim: number,
  quality: number,
  filterHint: FilterPreset | undefined,
  smartMonochrome: boolean
): Promise<EncodedPageImage> {
  if (typeof document === 'undefined') {
    const base64 = dataUrl.split(',')[1] ?? '';
    const isPng = dataUrl.startsWith('data:image/png');
    return {
      format: isPng ? 'png' : 'jpg',
      bytes: new Uint8Array(Buffer.from(base64, 'base64')),
      width: 595,
      height: 842,
    };
  }

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = reject;
    el.src = dataUrl;
  });

  const srcW = img.naturalWidth || img.width || 800;
  const srcH = img.naturalHeight || img.height || 1100;
  const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
  const w = Math.max(100, Math.round(srcW * scale));
  const h = Math.max(100, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (ctx) {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
  }

  let monoPngBytes: Uint8Array | null = null;
  if (ctx && smartMonochrome) {
    const imgData = ctx.getImageData(0, 0, w, h);
    const profile = analyzePageEncodeProfile(imgData.data, w, h, filterHint);

    if (profile.isBilevelText) {
      monoPngBytes = await encodeMonochromePng(imgData.data, w, h, 185);
    } else if (
      profile.isNearMonochrome ||
      filterHint === 'document' ||
      filterHint === 'clean_background'
    ) {
      // Snap subtle off-white paper grain cleanly to pure #FFFFFF so JPEG 8x8 DCT blocks compress near-zero
      const d = imgData.data;
      let modified = false;
      for (let i = 0; i < d.length; i += 4) {
        const r = d[i];
        const g = d[i + 1];
        const b = d[i + 2];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const chroma = Math.max(r, g, b) - Math.min(r, g, b);
        if (lum >= 234 && chroma <= 14) {
          d[i] = 255;
          d[i + 1] = 255;
          d[i + 2] = 255;
          modified = true;
        }
      }
      if (modified) {
        ctx.putImageData(imgData, 0, 0);
      }
    }
  }

  const jpegUrl = canvas.toDataURL('image/jpeg', quality);
  // Immediately release canvas backing store RAM before decoding the next page
  canvas.width = 0;
  canvas.height = 0;
  const bin = atob(jpegUrl.split(',')[1]);
  const jpegBytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    jpegBytes[i] = bin.charCodeAt(i);
  }

  // Pick lossless 1-bit monochrome PNG whenever it beats JPEG (usually 40-80% smaller with crisp text)
  if (monoPngBytes && monoPngBytes.byteLength <= jpegBytes.byteLength * 1.05) {
    return { format: 'png', bytes: monoPngBytes, width: w, height: h };
  }

  return { format: 'jpg', bytes: jpegBytes, width: w, height: h };
}

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const base64 = dataUrl.split(',')[1] ?? '';
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(base64, 'base64'));
  }
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function hexToRgbTuple(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  if (clean.length !== 6) return [0.15, 0.25, 0.45];
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
  return [r, g, b];
}

/**
 * Transliterates common non-WinAnsi symbols (₹, €, —, smart quotes, bullets, NBSP) and strips
 * unsupported Unicode scripts/emoji so pdf-lib's StandardFonts.Helvetica NEVER throws encoding
 * errors when exporting OCR text containing Hindi, Arabic, CJK, or currency symbols.
 */
export function toPdfSafeWinAnsiText(text: string): string {
  if (!text) return '';
  const mapped = text
    .replace(/\u20B9/g, 'Rs.')
    .replace(/\u20AC/g, 'EUR ')
    .replace(/\u00A3/g, 'GBP ')
    .replace(/\u00A5/g, 'JPY ')
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/[\u2018\u2019\u201A]/g, "'")
    .replace(/[\u201C\u201D\u201E]/g, '"')
    .replace(/\u2026/g, '...')
    .replace(/[\u2022\u00B7\u25CF]/g, '-')
    .replace(/\u00A0/g, ' ')
    .replace(/[\r\n\t]+/g, ' ');

  // Keep only WinAnsi-safe ASCII (0x20-0x7E) & Latin-1 Supplement (0xA0-0xFF) characters
  // excluding characters unsupported by Helvetica WinAnsi (e.g., 0xAD soft hyphen)
  return mapped
    .replace(/[^\x20-\x7E\xA1-\xAC\xAE-\xFF]/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Returns true when any page in the document is an extra-tall continuous roll (e.g., stitched
 * long grocery/pharmacy receipt with aspect ratio height/width > 2.15).
 */
export function isTallContinuousDocument(docRecord: Pick<DocumentRecord, 'pages'>): boolean {
  return docRecord.pages.some((p) => {
    const w = Math.max(1, p.width || 0);
    const h = Math.max(0, p.height || 0);
    return h / w > 2.15;
  });
}

function sanitizePdfText(text: string): string {
  return toPdfSafeWinAnsiText(text);
}

/**
 * Core single-pass PDF builder with smart content-aware monochrome/JPEG compression,
 * bounding-box-aligned invisible OCR text layer, and PDF object streams.
 */
async function buildPdfInternal(
  docRecord: DocumentRecord,
  options: PdfExportOptions,
  compOverride?: { maxDim: number; jpegQuality: number }
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(options.title || docRecord.title);
  pdfDoc.setAuthor(options.author || docRecord.metadata?.author || 'NOVA SCAN');
  pdfDoc.setSubject(options.subject || docRecord.metadata?.subject || docRecord.docType);
  pdfDoc.setKeywords(docRecord.tags);
  pdfDoc.setCreator('NOVA SCAN Document Studio');
  pdfDoc.setProducer('NOVA SCAN PDF Engine');
  pdfDoc.setCreationDate(new Date(docRecord.createdAt));

  const helvetica = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const helveticaBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const comp = compOverride ?? getCompressionSpec(options.quality, options.customQuality);
  const smartMonochrome = options.smartMonochrome ?? true;
  const pagesToExport: ScanPage[] = docRecord.pages;

  for (let idx = 0; idx < pagesToExport.length; idx++) {
    if (idx > 0 && idx % 3 === 0) {
      await new Promise((r) => setTimeout(r, 0));
    }
    const scanPage = pagesToExport[idx];
    let sourceDataUrl = scanPage.processedDataUrl || scanPage.originalDataUrl;
    if (
      typeof document !== 'undefined' &&
      comp.maxDim > PROXY_MAX_DIM &&
      Math.max(scanPage.width || 0, scanPage.height || 0) <= PROXY_MAX_DIM &&
      scanPage.originalDataUrl
    ) {
      try {
        const fullRender = await processPageNonDestructive(scanPage.originalDataUrl, {
          quad: scanPage.quad,
          edgeCurves: scanPage.edgeCurves,
          spineStretch: scanPage.spineStretch,
          spineSide: scanPage.spineSide,
          rotation: scanPage.rotation,
          filter: scanPage.filter,
          adjustments: scanPage.adjustments,
          tier: 'full',
        });
        sourceDataUrl = fullRender.dataUrl;
      } catch {
        // Fall back to existing processedDataUrl if full render fails
      }
    }

    const encoded = await encodePageImageSmart(
      sourceDataUrl,
      comp.maxDim,
      comp.jpegQuality,
      scanPage.filter,
      smartMonochrome
    );
    const embeddedImage =
      encoded.format === 'png'
        ? await pdfDoc.embedPng(encoded.bytes)
        : await pdfDoc.embedJpg(encoded.bytes);

    // Determine target page dimensions in points
    let pageW: number;
    let pageH: number;
    if (options.pageSize === 'auto') {
      const aspect = encoded.height / Math.max(1, encoded.width);
      if (aspect > 2.15) {
        // Continuous receipt roll: keep crisp, readable full receipt width (~5 in = 360pt)
        pageW = 360;
        pageH = Math.min(14_000, Math.round(pageW * aspect));
      } else {
        const targetLong = 841.89; // A4 long edge in pt
        const scale = targetLong / Math.max(encoded.width, encoded.height);
        pageW = encoded.width * scale;
        pageH = encoded.height * scale;
      }
    } else if (options.pageSize === 'Custom') {
      pageW = Math.max(200, options.customWidthPt ?? 595.28);
      pageH = Math.max(200, options.customHeightPt ?? 841.89);
    } else {
      const [stdW, stdH] = PAGE_SIZES_PT[options.pageSize];
      const isLandscape = encoded.width > encoded.height;
      pageW = isLandscape ? stdH : stdW;
      pageH = isLandscape ? stdW : stdH;
    }

    const page = pdfDoc.addPage([pageW, pageH]);

    // Precompute image placement rect so invisible OCR bounding boxes & annotations align 1:1
    const padTop = options.headerText ? 26 : 12;
    const padBottom = options.footerText || options.includePageNumbers ? 26 : 12;
    const padX = 12;
    const availW = Math.max(100, pageW - padX * 2);
    const availH = Math.max(100, pageH - padTop - padBottom);
    const imgScale = Math.min(availW / encoded.width, availH / encoded.height);
    const drawW = encoded.width * imgScale;
    const drawH = encoded.height * imgScale;
    const drawX = (pageW - drawW) / 2;
    const drawY = padBottom + (availH - drawH) / 2;

    // 1. Searchable OCR Invisible Text Layer aligned to actual structured block bounding boxes
    if (options.searchableOcrLayer && scanPage.ocrText.trim()) {
      const blocks = extractStructuredOcrBlocks(scanPage.ocrText);
      if (blocks.length > 0) {
        for (const block of blocks) {
          const cleanText = sanitizePdfText(block.text).trim();
          if (!cleanText) continue;
          const boxW = Math.max(18, block.bbox.width * drawW);
          const boxH = Math.max(6, block.bbox.height * drawH);
          const pdfX = drawX + block.bbox.x * drawW;
          const pdfY = drawY + drawH * (1 - (block.bbox.y + block.bbox.height));

          // Fit invisible font size to both bbox height and horizontal width
          let fontSize = Math.max(5.5, Math.min(14, boxH * 0.78));
          const textWidthAtSize = helvetica.widthOfTextAtSize(cleanText, fontSize);
          if (textWidthAtSize > boxW && textWidthAtSize > 0) {
            fontSize = Math.max(4.5, fontSize * (boxW / textWidthAtSize));
          }

          page.drawText(cleanText, {
            x: Math.max(8, Math.min(pageW - 16, pdfX)),
            y: Math.max(12, Math.min(pageH - 12, pdfY)),
            size: fontSize,
            font: helvetica,
            color: rgb(0, 0, 0),
            opacity: 0.001,
          });
        }
      } else {
        const lines = scanPage.ocrText
          .split(/\r?\n/)
          .map((l) => sanitizePdfText(l).trim())
          .filter(Boolean);
        const margin = 36;
        const usableHeight = pageH - margin * 2;
        const lineStep = Math.min(18, Math.max(8, usableHeight / Math.max(1, lines.length)));
        const fontSize = Math.min(11, Math.max(6, lineStep * 0.72));

        for (let li = 0; li < lines.length; li++) {
          const yPos = pageH - margin - (li + 1) * lineStep;
          if (yPos < 18) break;
          page.drawText(lines[li], {
            x: margin,
            y: yPos,
            size: fontSize,
            font: helvetica,
            color: rgb(0, 0, 0),
            opacity: 0.001,
          });
        }
      }
    }

    // 2. Draw scanned page image centered on page
    page.drawImage(embeddedImage, {
      x: drawX,
      y: drawY,
      width: drawW,
      height: drawH,
    });

    // 3. Flatten Annotations (highlights, text boxes, notes, signatures)
    if (options.flattenAnnotations && scanPage.annotations.length > 0) {
      for (const ann of scanPage.annotations) {
        const ax = drawX + ann.x * drawW;
        const aw = Math.max(24, ann.width * drawW);
        const ah = Math.max(14, ann.height * drawH);
        const ay = drawY + drawH - ann.y * drawH - ah;

        if (ann.type === 'highlight') {
          const [r, g, b] = hexToRgbTuple(ann.color || '#FACC15');
          page.drawRectangle({
            x: ax,
            y: ay,
            width: aw,
            height: ah,
            color: rgb(r, g, b),
            opacity: 0.35,
          });
        } else if (ann.type === 'note') {
          page.drawRectangle({
            x: ax,
            y: ay,
            width: aw,
            height: ah,
            color: rgb(0.99, 0.96, 0.8),
            borderColor: rgb(0.85, 0.65, 0.12),
            borderWidth: 1,
          });
          page.drawText(sanitizePdfText(ann.text || 'Note'), {
            x: ax + 4,
            y: ay + ah - 12,
            size: Math.max(8, Math.min(12, ann.fontSize || 9)),
            font: helvetica,
            color: rgb(0.25, 0.2, 0.08),
          });
        } else if (ann.type === 'text' && ann.text) {
          const [r, g, b] = hexToRgbTuple(ann.color || '#0F172A');
          page.drawText(sanitizePdfText(ann.text), {
            x: ax,
            y: ay + ah * 0.25,
            size: Math.max(9, Math.min(24, ann.fontSize || 12)),
            font: helveticaBold,
            color: rgb(r, g, b),
          });
        } else if (ann.type === 'signature' && ann.imageDataUrl) {
          try {
            const sigBytes = dataUrlToBytes(ann.imageDataUrl);
            const sigImg = ann.imageDataUrl.includes('image/png')
              ? await pdfDoc.embedPng(sigBytes)
              : await pdfDoc.embedJpg(sigBytes);
            page.drawImage(sigImg, {
              x: ax,
              y: ay,
              width: aw,
              height: ah,
            });
          } catch {
            // Skip malformed signature asset safely
          }
        }
      }
    }

    // 4. Watermark
    const wm = options.watermark ?? docRecord.watermark;
    if (wm?.enabled && wm.text.trim()) {
      const [wr, wg, wb] = hexToRgbTuple(wm.color || '#475569');
      const text = sanitizePdfText(wm.text.trim());
      const wmSize = Math.max(16, Math.min(72, wm.fontSize || 38));
      const textWidth = helveticaBold.widthOfTextAtSize(text, wmSize);
      page.drawText(text, {
        x: pageW / 2 - textWidth * 0.38,
        y: pageH / 2 - wmSize * 0.2,
        size: wmSize,
        font: helveticaBold,
        color: rgb(wr, wg, wb),
        opacity: Math.max(0.05, Math.min(0.6, wm.opacity || 0.16)),
        rotate: degrees(wm.rotation ?? 35),
      });
    }

    // 5. Header, Footer & Page Number
    if (options.headerText?.trim()) {
      page.drawText(sanitizePdfText(options.headerText.trim()), {
        x: 24,
        y: pageH - 18,
        size: 9,
        font: helvetica,
        color: rgb(0.4, 0.45, 0.52),
      });
    }

    if (options.footerText?.trim()) {
      page.drawText(sanitizePdfText(options.footerText.trim()), {
        x: 24,
        y: 10,
        size: 9,
        font: helvetica,
        color: rgb(0.4, 0.45, 0.52),
      });
    }

    if (options.includePageNumbers) {
      const label = `Page ${idx + 1} of ${pagesToExport.length}`;
      const labelW = helvetica.widthOfTextAtSize(label, 9);
      page.drawText(label, {
        x: pageW - labelW - 24,
        y: 10,
        size: 9,
        font: helvetica,
        color: rgb(0.4, 0.45, 0.52),
      });
    }
  }

  return pdfDoc.save({ useObjectStreams: true });
}

/**
 * Generates a real, standards-compliant PDF binary from a NOVA SCAN DocumentRecord.
 * When `options.targetMaxBytes` is specified (e.g. 500 KB, 1 MB, 2 MB for strict upload portals),
 * runs a fast bounded binary search over (maxDim, jpegQuality) to fit cleanly under the target cap
 * while maximizing sharpness and preserving searchable OCR layers.
 */
export async function buildPdfFromDocument(
  docRecord: DocumentRecord,
  options: PdfExportOptions
): Promise<Uint8Array> {
  const targetMaxBytes = options.targetMaxBytes;
  const initialSpec = getCompressionSpec(options.quality, options.customQuality);
  const initialBytes = await buildPdfInternal(docRecord, options, initialSpec);

  if (!targetMaxBytes || targetMaxBytes <= 0 || initialBytes.byteLength <= targetMaxBytes) {
    return initialBytes;
  }

  // Binary search along a continuous quality/resolution ladder (t in [0..1])
  // t = 0 -> (680px, q=0.32), t = 1 -> initialSpec
  let lo = 0;
  let hi = 1;
  let bestUnder: Uint8Array | null = null;
  let smallestSeen = initialBytes;

  for (let iter = 0; iter < 4; iter++) {
    const mid = (lo + hi) * 0.5;
    const candidateSpec = {
      maxDim: Math.round(680 + (initialSpec.maxDim - 680) * mid),
      jpegQuality: Number((0.32 + (initialSpec.jpegQuality - 0.32) * mid).toFixed(2)),
    };
    const candidateBytes = await buildPdfInternal(
      docRecord,
      { ...options, smartMonochrome: true },
      candidateSpec
    );

    if (candidateBytes.byteLength < smallestSeen.byteLength) {
      smallestSeen = candidateBytes;
    }

    if (candidateBytes.byteLength <= targetMaxBytes) {
      bestUnder = candidateBytes;
      lo = mid; // Try higher crispness while staying under cap
    } else {
      hi = mid; // Tighten resolution & JPEG quality
    }
  }

  return bestUnder ?? smallestSeen;
}

export interface PdfLivePreviewEstimate {
  estimatedBytes: number;
  exact: boolean;
  pageOnePreviewDataUrl: string;
  pageOneFormat: 'png' | 'jpg';
  pageOneDimensions: { width: number; height: number };
  fitsTargetCap: boolean;
}

function uint8ToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Computes a fast (~50-120ms) live compressed PDF size estimate + actual post-compression
 * Page-1 legibility preview for the Export PDF modal without re-running heavy full-tier warps.
 */
export async function estimatePdfExportPreview(
  docRecord: DocumentRecord,
  options: PdfExportOptions
): Promise<PdfLivePreviewEstimate> {
  const pages = docRecord.pages;
  const firstPage = pages[0];
  const initialSpec = getCompressionSpec(options.quality, options.customQuality);
  const smartMonochrome = options.smartMonochrome ?? true;
  const ocrOverhead = options.searchableOcrLayer
    ? pages.reduce((s, p) => s + Math.min(4096, Math.round((p.ocrText?.length ?? 0) * 1.15)), 0)
    : 0;
  const baseOverhead = 8_500 + pages.length * 1_450 + ocrOverhead;

  const estimateForSpec = async (spec: { maxDim: number; jpegQuality: number }) => {
    let pageOneEncoded: EncodedPageImage | null = null;
    let totalImageBytes = 0;
    const sampleCount = Math.min(pages.length, 4);

    for (let i = 0; i < sampleCount; i++) {
      const pg = pages[i];
      const src = pg.processedDataUrl || pg.originalDataUrl;
      if (!src) continue;
      const enc = await encodePageImageSmart(
        src,
        spec.maxDim,
        spec.jpegQuality,
        pg.filter,
        smartMonochrome
      );
      if (i === 0) pageOneEncoded = enc;
      totalImageBytes += enc.bytes.byteLength;
    }

    const avgPageBytes = sampleCount > 0 ? totalImageBytes / sampleCount : 42_000;
    const extrapolatedImageBytes =
      sampleCount === pages.length
        ? totalImageBytes
        : Math.round(totalImageBytes + avgPageBytes * (pages.length - sampleCount));

    return {
      estimatedBytes: extrapolatedImageBytes + baseOverhead,
      pageOneEncoded,
      exact: sampleCount === pages.length,
    };
  };

  let best = await estimateForSpec(initialSpec);
  const targetMaxBytes = options.targetMaxBytes;

  if (targetMaxBytes && targetMaxBytes > 0 && best.estimatedBytes > targetMaxBytes) {
    let lo = 0;
    let hi = 1;
    let bestUnder: typeof best | null = null;
    let smallest = best;

    for (let iter = 0; iter < 3; iter++) {
      const mid = (lo + hi) * 0.5;
      const candidateSpec = {
        maxDim: Math.round(680 + (initialSpec.maxDim - 680) * mid),
        jpegQuality: Number((0.32 + (initialSpec.jpegQuality - 0.32) * mid).toFixed(2)),
      };
      const candidate = await estimateForSpec(candidateSpec);
      if (candidate.estimatedBytes < smallest.estimatedBytes) {
        smallest = candidate;
      }
      if (candidate.estimatedBytes <= targetMaxBytes) {
        bestUnder = candidate;
        lo = mid;
      } else {
        hi = mid;
      }
    }
    best = bestUnder ?? smallest;
  }

  const mime = best.pageOneEncoded?.format === 'png' ? 'image/png' : 'image/jpeg';
  const pageOnePreviewDataUrl = best.pageOneEncoded
    ? `data:${mime};base64,${uint8ToBase64(best.pageOneEncoded.bytes)}`
    : firstPage?.processedDataUrl || firstPage?.originalDataUrl || '';

  const fitsTargetCap =
    !targetMaxBytes || targetMaxBytes <= 0 || best.estimatedBytes <= targetMaxBytes;

  return {
    estimatedBytes: best.estimatedBytes,
    exact: best.exact,
    pageOnePreviewDataUrl,
    pageOneFormat: best.pageOneEncoded?.format ?? 'jpg',
    pageOneDimensions: {
      width: best.pageOneEncoded?.width ?? firstPage?.width ?? 0,
      height: best.pageOneEncoded?.height ?? firstPage?.height ?? 0,
    },
    fitsTargetCap,
  };
}

/**
 * Merges multiple PDF binaries into a single PDF document with object stream compression.
 */
export async function mergePdfBytes(pdfBinaries: Uint8Array[]): Promise<Uint8Array> {
  if (pdfBinaries.length === 0) {
    throw new Error('Provide at least one PDF to merge');
  }
  const merged = await PDFDocument.create();
  merged.setCreator('NOVA SCAN PDF Merger');

  for (const bytes of pdfBinaries) {
    const src = await PDFDocument.load(bytes);
    const copiedPages = await merged.copyPages(src, src.getPageIndices());
    for (const p of copiedPages) {
      merged.addPage(p);
    }
  }
  return merged.save({ useObjectStreams: true });
}

/**
 * Splits a PDF binary keeping only the specified 0-based page indices.
 */
export async function splitPdfBytes(
  pdfBytes: Uint8Array,
  pageIndicesZeroBased: number[]
): Promise<Uint8Array> {
  const src = await PDFDocument.load(pdfBytes);
  const validIndices = pageIndicesZeroBased.filter((i) => i >= 0 && i < src.getPageCount());
  if (validIndices.length === 0) {
    throw new Error('No valid pages selected for split');
  }
  const out = await PDFDocument.create();
  out.setCreator('NOVA SCAN PDF Splitter');
  const copied = await out.copyPages(src, validIndices);
  for (const p of copied) {
    out.addPage(p);
  }
  return out.save({ useObjectStreams: true });
}

/**
 * Inspects real PDF metadata and page dimensions.
 */
export async function inspectPdfMetadata(pdfBytes: Uint8Array): Promise<PdfMetadataInfo> {
  const pdf = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const pages = pdf.getPages();
  return {
    title: pdf.getTitle() || 'Untitled PDF',
    author: pdf.getAuthor() || 'Not specified',
    subject: pdf.getSubject() || 'Not specified',
    creator: pdf.getCreator() || 'Unknown',
    producer: pdf.getProducer() || 'Unknown',
    pageCount: pages.length,
    fileSizeBytes: pdfBytes.byteLength,
    pageSizes: pages.map((p, i) => ({
      page: i + 1,
      widthPt: Math.round(p.getWidth()),
      heightPt: Math.round(p.getHeight()),
    })),
    creationDate: pdf.getCreationDate()?.toISOString(),
  };
}

/**
 * Triggers a clean file download in the browser.
 */
export function triggerFileDownload(
  content: Uint8Array | Blob | string,
  filename: string,
  mimeType = 'application/pdf'
): void {
  const blob =
    content instanceof Blob
      ? content
      : typeof content === 'string'
      ? new Blob([content], { type: mimeType })
      : new Blob([content as unknown as BlobPart], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
