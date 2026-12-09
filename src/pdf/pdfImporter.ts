import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  DEFAULT_ADJUSTMENTS,
  type DocumentRecord,
  type FilterPreset,
  type ScanPage,
} from '../types/document';
import { IDENTITY_QUAD, getDefaultEdgeCurves } from '../vision/perspective';
import { ARCHIVAL_IMPORT_MAX_DIM } from '../storage/documentDb';
import { parsePageRanges } from './pdfEngine';
import {
  classifyDocument,
  computeOcrQualityMetrics,
  extractEntities,
  extractLocalFormFields,
  extractLocalReceiptData,
  extractLocalTables,
  extractStructuredOcrBlocks,
  suggestSmartFilename,
} from '../ocr/localIntelligence';

if (typeof window !== 'undefined' && pdfjsLib.GlobalWorkerOptions) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
}

export class PdfPasswordRequiredError extends Error {
  readonly reason: 'need_password' | 'incorrect_password';
  constructor(reason: 'need_password' | 'incorrect_password') {
    super(
      reason === 'incorrect_password'
        ? 'Incorrect PDF password. Please try again.'
        : 'This PDF is password-protected.'
    );
    this.name = 'PdfPasswordRequiredError';
    this.reason = reason;
  }
}

export class PdfLargeDocumentPromptError extends Error {
  readonly totalPages: number;
  constructor(totalPages: number) {
    super(`PDF has ${totalPages} pages. Please select a page range to import.`);
    this.name = 'PdfLargeDocumentPromptError';
    this.totalPages = totalPages;
  }
}

export interface PdfImportOptions {
  defaultFilter?: FilterPreset;
  maxPages?: number;
  password?: string;
  pageRange?: string;
  promptOverPageLimit?: boolean;
  onProgress?: (currentPage: number, totalPages: number) => void;
}

/**
 * Groups pdf.js text content items by approximate baseline Y coordinate so extracted PDF text
 * keeps clean reading-order lines and table rows.
 */
function formatPdfTextItems(items: unknown[]): string {
  const rows: { y: number; parts: { x: number; text: string }[] }[] = [];

  for (const raw of items) {
    if (!raw || typeof raw !== 'object' || !('str' in raw)) continue;
    const item = raw as { str?: string; transform?: number[] };
    const text = (item.str ?? '').trim();
    if (!text) continue;
    const x = Array.isArray(item.transform) ? Number(item.transform[4] ?? 0) : 0;
    const y = Array.isArray(item.transform) ? Number(item.transform[5] ?? 0) : 0;

    let bucket = rows.find((r) => Math.abs(r.y - y) <= 5);
    if (!bucket) {
      bucket = { y, parts: [] };
      rows.push(bucket);
    }
    bucket.parts.push({ x, text });
  }

  // PDF coordinates have Y increasing upward, so sort descending by Y, then left-to-right by X
  rows.sort((a, b) => b.y - a.y);
  return rows
    .map((row) => {
      row.parts.sort((a, b) => a.x - b.x);
      return row.parts.map((p) => p.text).join(' ').replace(/\s{2,}/g, ' ').trim();
    })
    .filter(Boolean)
    .join('\n');
}

/**
 * Imports an existing `.pdf` file directly into an editable NOVA SCAN DocumentRecord:
 * rasterizes each page to crisp JPEG (capped to 300-DPI archival resolution), uses full-bleed
 * IDENTITY_QUAD (0% border trim), extracts native embedded PDF text into the OCR layer,
 * and supports password-protected & large multi-page PDFs with page-range selection.
 */
export async function buildDocumentFromPdfFile(
  file: File,
  options: PdfImportOptions = {}
): Promise<DocumentRecord> {
  const maxPages = options.maxPages ?? 50;
  const buffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(buffer),
    password: options.password,
  });

  let pdf: pdfjsLib.PDFDocumentProxy;
  try {
    pdf = await loadingTask.promise;
  } catch (err: unknown) {
    const pdfErr = err as { name?: string; code?: number; message?: string } | null;
    if (
      pdfErr?.name === 'PasswordException' ||
      pdfErr?.code === 1 ||
      pdfErr?.code === 2 ||
      /password/i.test(pdfErr?.message || '')
    ) {
      const reason =
        pdfErr?.code === 2 || Boolean(options.password)
          ? 'incorrect_password'
          : 'need_password';
      throw new PdfPasswordRequiredError(reason);
    }
    throw err;
  }

  if (pdf.numPages === 0) {
    await loadingTask.destroy();
    throw new Error('The selected PDF file contains no pages.');
  }

  if (options.promptOverPageLimit && !options.pageRange && pdf.numPages > maxPages) {
    const total = pdf.numPages;
    await loadingTask.destroy();
    throw new PdfLargeDocumentPromptError(total);
  }

  let selectedPageNumbers: number[];
  if (options.pageRange && options.pageRange.trim()) {
    const zeroBased = parsePageRanges(options.pageRange, pdf.numPages);
    selectedPageNumbers =
      zeroBased.length > 0
        ? zeroBased.map((i) => i + 1)
        : Array.from({ length: Math.min(pdf.numPages, maxPages) }, (_, i) => i + 1);
  } else {
    const count = Math.min(pdf.numPages, maxPages);
    selectedPageNumbers = Array.from({ length: count }, (_, i) => i + 1);
  }

  const pages: ScanPage[] = [];
  const defaultCurves = getDefaultEdgeCurves(IDENTITY_QUAD);

  for (let idx = 0; idx < selectedPageNumbers.length; idx++) {
    const p = selectedPageNumbers[idx];
    options.onProgress?.(idx + 1, selectedPageNumbers.length);
    const pdfPage = await pdf.getPage(p);
    const baseViewport = pdfPage.getViewport({ scale: 1 });
    const targetLongEdge = Math.min(ARCHIVAL_IMPORT_MAX_DIM, 1750);
    const baseLong = Math.max(1, Math.max(baseViewport.width, baseViewport.height));
    const renderScale = Math.max(1, Math.min(2.5, targetLongEdge / baseLong));
    const viewport = pdfPage.getViewport({ scale: renderScale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas 2D context unavailable for PDF import.');
    }

    // Fill pure white paper background for transparent PDFs
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await pdfPage.render({
      canvasContext: ctx,
      canvas,
      viewport,
    }).promise;

    const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
    const width = canvas.width;
    const height = canvas.height;
    canvas.width = 0;
    canvas.height = 0;

    let extractedText = '';
    try {
      const textContent = await pdfPage.getTextContent();
      extractedText = formatPdfTextItems(textContent.items as unknown[]);
    } catch {
      extractedText = '';
    }

    pages.push({
      id: `page-${Date.now()}-${p}-${Math.random().toString(36).slice(2, 6)}`,
      pageNumber: idx + 1,
      originalDataUrl: dataUrl,
      processedDataUrl: dataUrl,
      width,
      height,
      quad: IDENTITY_QUAD,
      edgeCurves: defaultCurves,
      rotation: 0,
      filter: 'original',
      adjustments: { ...DEFAULT_ADJUSTMENTS },
      ocrText: extractedText,
      annotations: [],
      createdAt: Date.now(),
    });
  }

  await loadingTask.destroy();

  const combinedText = pages.map((pg) => pg.ocrText).filter(Boolean).join('\n\n');
  const docType = combinedText ? classifyDocument(combinedText).type : 'General';
  const entities = extractEntities(combinedText);
  const tables = extractLocalTables(combinedText);
  const receipt = extractLocalReceiptData(combinedText);
  const formFields = extractLocalFormFields(combinedText);
  const blocks = extractStructuredOcrBlocks(combinedText);
  const ocrMetrics = computeOcrQualityMetrics(combinedText, blocks);

  const cleanFileTitle = file.name.trim() || suggestSmartFilename(combinedText, docType);
  const finalTitle = cleanFileTitle.toLowerCase().endsWith('.pdf')
    ? cleanFileTitle
    : `${cleanFileTitle}.pdf`;

  const sizeBytes = pages.reduce((sum, pg) => sum + Math.round(pg.processedDataUrl.length * 0.75), 0);
  const now = Date.now();

  return {
    id: `doc-pdf-${now}-${Math.random().toString(36).slice(2, 6)}`,
    title: finalTitle,
    docType,
    folder: docType === 'Invoice' ? 'Finance' : docType === 'Receipt' ? 'Expenses' : 'General',
    tags: [docType.toLowerCase(), 'imported-pdf'],
    pages,
    favorite: false,
    archived: false,
    trashed: false,
    inVault: false,
    sizeBytes,
    createdAt: now,
    updatedAt: now,
    intelligence: {
      language: 'en',
      summary: combinedText
        ? `Imported ${pages.length}-page PDF (${ocrMetrics.wordCount} words indexed locally).`
        : `Imported ${pages.length}-page scanned PDF ready for enhancement and OCR.`,
      keyPoints: [
        `${pages.length} editable ${pages.length === 1 ? 'page' : 'pages'} rasterized offline`,
        combinedText ? `${ocrMetrics.wordCount} embedded words extracted` : 'No embedded PDF text layer detected',
      ],
      suggestedFilename: finalTitle,
      entities,
      receipt,
      tables,
      formFields,
      blocks,
      ocrConfidence: combinedText ? ocrMetrics.overallConfidence : 0,
      lastAnalyzedAt: now,
      analyzedBy: 'local',
    },
  };
}
