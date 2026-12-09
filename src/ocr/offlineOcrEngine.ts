import type { DocumentRecord } from '../types/document';
import {
  classifyDocument,
  computeOcrQualityMetrics,
  extractEntities,
  extractLocalFormFields,
  extractLocalReceiptData,
  extractLocalTables,
  extractStructuredOcrBlocks,
  suggestSmartFilename,
} from './localIntelligence';

export interface OfflineOcrProgress {
  status: string;
  progress: number; // 0..1
}

export interface OfflineOcrResult {
  text: string;
  confidence: number; // 0..100
  language: string;
}

interface MinimalTesseractWorker {
  recognize: (
    image: string
  ) => Promise<{ data: { text?: string; confidence?: number } }>;
  terminate: () => Promise<unknown>;
}

let cachedWorker: MinimalTesseractWorker | null = null;
let cachedLang = 'eng';
let activeProgressCb: ((p: OfflineOcrProgress) => void) | null = null;

async function getOrCreateWorker(lang = 'eng'): Promise<MinimalTesseractWorker> {
  if (cachedWorker && cachedLang === lang) {
    return cachedWorker;
  }
  if (cachedWorker) {
    try {
      await cachedWorker.terminate();
    } catch {
      // Ignore cleanup errors from stale worker
    }
    cachedWorker = null;
  }

  const tesseract = await import('tesseract.js');
  const worker = await tesseract.createWorker(lang, 1, {
    logger: (m: { status?: string; progress?: number }) => {
      if (activeProgressCb) {
        activeProgressCb({
          status: m.status || 'recognizing text',
          progress: typeof m.progress === 'number' ? Math.max(0, Math.min(1, m.progress)) : 0,
        });
      }
    },
  });
  cachedWorker = worker as unknown as MinimalTesseractWorker;
  cachedLang = lang;
  return cachedWorker;
}

/**
 * Runs 100% on-device OCR via Tesseract WASM without requiring Cloud AI consent, API keys,
 * or uploading document pixels to any external server.
 */
export async function runOfflineOcrOnImage(
  imageDataUrl: string,
  options: {
    lang?: string;
    onProgress?: (p: OfflineOcrProgress) => void;
  } = {}
): Promise<OfflineOcrResult> {
  const lang = options.lang || 'eng';
  activeProgressCb = options.onProgress ?? null;
  try {
    const worker = await getOrCreateWorker(lang);
    const { data } = await worker.recognize(imageDataUrl);
    const cleanedText = (data.text || '')
      .replace(/\r\n/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    const rawConf = typeof data.confidence === 'number' && Number.isFinite(data.confidence)
      ? Math.round(Math.max(0, Math.min(99, data.confidence)))
      : 0;
    return {
      text: cleanedText,
      confidence: rawConf,
      language: lang === 'eng' ? 'English' : lang,
    };
  } finally {
    activeProgressCb = null;
  }
}

export async function terminateOfflineOcrWorker(): Promise<void> {
  if (!cachedWorker) return;
  try {
    await cachedWorker.terminate();
  } catch {
    // Ignore
  } finally {
    cachedWorker = null;
  }
}

/**
 * Pure helper that merges extracted offline OCR text into a DocumentRecord and refreshes
 * all local intelligence fields (classification, entities, receipt totals, tables, forms, filename).
 */
export function mergeOfflineOcrIntoDocument(
  doc: DocumentRecord,
  pageIndex: number,
  extractedText: string,
  confidence: number
): DocumentRecord {
  const updatedPages = doc.pages.map((p, idx) =>
    idx === pageIndex ? { ...p, ocrText: extractedText } : p
  );
  const combined = updatedPages
    .map((p) => p.ocrText)
    .filter(Boolean)
    .join('\n\n');

  const classified = combined ? classifyDocument(combined) : { type: doc.docType, confidence: 0 };
  const blocks = extractStructuredOcrBlocks(extractedText);
  const localMetrics = computeOcrQualityMetrics(extractedText, blocks);
  const finalConfidence =
    confidence > 0
      ? Math.round(confidence * 0.65 + localMetrics.overallConfidence * 0.35)
      : localMetrics.overallConfidence;

  const now = Date.now();
  return {
    ...doc,
    docType: combined ? classified.type : doc.docType,
    pages: updatedPages,
    intelligence: {
      ...doc.intelligence,
      language: doc.intelligence.language || 'English',
      summary: combined
        ? `On-device offline OCR indexed ${localMetrics.wordCount} words across ${updatedPages.length} ${updatedPages.length === 1 ? 'page' : 'pages'}.`
        : doc.intelligence.summary,
      entities: extractEntities(combined),
      receipt: extractLocalReceiptData(combined),
      tables: extractLocalTables(combined),
      formFields: extractLocalFormFields(combined),
      blocks,
      ocrConfidence: Math.max(0, Math.min(99, finalConfidence)),
      suggestedFilename: combined
        ? suggestSmartFilename(combined, classified.type)
        : doc.intelligence.suggestedFilename,
      lastAnalyzedAt: now,
      analyzedBy: 'local',
    },
    updatedAt: now,
  };
}
