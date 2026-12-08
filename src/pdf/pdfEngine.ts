import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import type {
  DocumentRecord,
  PdfExportOptions,
  PdfPageSize,
  PdfQualityPreset,
  ScanPage,
} from '../types/document';
import { PROXY_MAX_DIM, processPageNonDestructive } from '../vision/imageProcessor';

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

function getCompressionSpec(
  preset: PdfQualityPreset,
  customQuality?: number
): { maxDim: number; jpegQuality: number } {
  switch (preset) {
    case 'low':
      return { maxDim: 960, jpegQuality: 0.52 };
    case 'balanced':
      return { maxDim: 1350, jpegQuality: 0.78 };
    case 'high':
      return { maxDim: 1900, jpegQuality: 0.91 };
    case 'original':
      return { maxDim: 2600, jpegQuality: 0.96 };
    case 'custom':
      return { maxDim: 1600, jpegQuality: Math.max(0.25, Math.min(0.98, customQuality ?? 0.8)) };
  }
}

async function reencodeDataUrlAsJpeg(
  dataUrl: string,
  maxDim: number,
  quality: number
): Promise<{ bytes: Uint8Array; width: number; height: number }> {
  if (typeof document === 'undefined') {
    const base64 = dataUrl.split(',')[1] ?? '';
    return {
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
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
  }

  const jpegUrl = canvas.toDataURL('image/jpeg', quality);
  // Immediately release canvas backing store RAM before decoding the next page in a large batch
  canvas.width = 0;
  canvas.height = 0;
  const bin = atob(jpegUrl.split(',')[1]);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return { bytes, width: w, height: h };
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

function sanitizePdfText(text: string): string {
  // Standard PDF WinAnsi fonts only support Latin-1 characters
  return text.replace(/[^\x20-\x7E\xA0-\xFF]/g, ' ');
}

/**
 * Generates a real, standards-compliant PDF binary from a NOVA SCAN DocumentRecord.
 * Streams one page at a time, releasing canvas buffers immediately and yielding to the event loop
 * so 50-100 page batches never spike memory or freeze the UI.
 */
export async function buildPdfFromDocument(
  docRecord: DocumentRecord,
  options: PdfExportOptions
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

  const comp = getCompressionSpec(options.quality, options.customQuality);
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
    const encoded = await reencodeDataUrlAsJpeg(
      sourceDataUrl,
      comp.maxDim,
      comp.jpegQuality
    );
    const embeddedImage = await pdfDoc.embedJpg(encoded.bytes);

    // Determine target page dimensions in points
    let pageW: number;
    let pageH: number;
    if (options.pageSize === 'auto') {
      const targetLong = 841.89; // A4 long edge in pt
      const scale = targetLong / Math.max(encoded.width, encoded.height);
      pageW = encoded.width * scale;
      pageH = encoded.height * scale;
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

    // 1. Optional Searchable OCR Invisible Text Layer drawn underneath the scan image
    // so PDF readers can select, copy, and search text without altering visual fidelity.
    if (options.searchableOcrLayer && scanPage.ocrText.trim()) {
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
        page.drawText(lines[li].slice(0, 140), {
          x: margin,
          y: yPos,
          size: fontSize,
          font: helvetica,
          color: rgb(1, 1, 1),
          opacity: 0.01,
        });
      }
    }

    // 2. Fit scanned image onto page maintaining exact aspect ratio
    const headerFootPad = options.headerText || options.footerText || options.includePageNumbers ? 28 : 0;
    const availW = pageW;
    const availH = pageH - headerFootPad * 2;
    const imgRatio = encoded.width / encoded.height;
    const boxRatio = availW / availH;
    let drawW = availW;
    let drawH = availH;
    if (imgRatio > boxRatio) {
      drawH = availW / imgRatio;
    } else {
      drawW = availH * imgRatio;
    }
    const offsetX = (pageW - drawW) / 2;
    const offsetY = headerFootPad + (availH - drawH) / 2;

    page.drawImage(embeddedImage, {
      x: offsetX,
      y: offsetY,
      width: drawW,
      height: drawH,
    });

    // 3. Flattened Annotations & Digital Signatures
    if (options.flattenAnnotations && scanPage.annotations.length > 0) {
      for (const ann of scanPage.annotations) {
        const ax = offsetX + ann.x * drawW;
        const aw = ann.width * drawW;
        const ah = ann.height * drawH;
        const ay = offsetY + drawH - ann.y * drawH - ah;

        if (ann.type === 'highlight') {
          const [r, g, b] = hexToRgbTuple(ann.color || '#FACC15');
          page.drawRectangle({
            x: ax,
            y: ay,
            width: aw,
            height: ah,
            color: rgb(r, g, b),
            opacity: 0.32,
          });
        } else if (ann.type === 'text' || ann.type === 'note') {
          const [r, g, b] = hexToRgbTuple(ann.color || '#1E293B');
          if (ann.type === 'note') {
            page.drawRectangle({
              x: ax - 4,
              y: ay - 4,
              width: aw + 8,
              height: ah + 8,
              color: rgb(0.99, 0.97, 0.85),
              borderColor: rgb(0.85, 0.72, 0.25),
              borderWidth: 0.75,
            });
          }
          page.drawText(sanitizePdfText(ann.text || ''), {
            x: ax,
            y: ay + ah * 0.35,
            size: ann.fontSize || 12,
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

  return pdfDoc.save();
}

/**
 * Merges multiple PDF binaries into a single PDF document.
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
  return merged.save();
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
  return out.save();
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
