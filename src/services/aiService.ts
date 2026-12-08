import type {
  DocumentType,
  FormFieldItem,
  OcrLayoutBlock,
  ReceiptData,
  TableData,
} from '../types/document';

export interface CloudOcrResult {
  extractedText: string;
  language: string;
  docType: DocumentType;
  suggestedFilename: string;
  summary: string;
  keyPoints: string[];
  receipt?: ReceiptData | null;
  tables: TableData[];
  formFields: FormFieldItem[];
  blocks?: OcrLayoutBlock[];
  ocrConfidence?: number;
}

const REQUEST_TIMEOUT_MS = 30_000;

/**
 * Pre-OCR image enhancer & payload optimizer:
 * Downscales large 4K/12MP scans to max 1600px JPEG (84%) and applies mild
 * luminance contrast stretch so faint receipts and shadowed text achieve maximum OCR accuracy
 * while cutting transfer size by ~75%.
 */
async function optimizeImageForCloudUpload(
  imageDataUrl: string,
  maxEdge = 1600,
  quality = 0.84
): Promise<string> {
  if (typeof document === 'undefined' || !imageDataUrl.startsWith('data:image/')) {
    return imageDataUrl;
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const largest = Math.max(img.naturalWidth, img.naturalHeight);
      const scale = Math.min(1, maxEdge / Math.max(1, largest));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(imageDataUrl);
        return;
      }
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.filter = 'contrast(1.12) brightness(1.03)';
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      ctx.filter = 'none';
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => resolve(imageDataUrl);
    img.src = imageDataUrl;
  });
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({ error: 'Invalid server response' }));
    if (!res.ok) {
      throw new Error(data.error || `Request failed with status ${res.status}`);
    }
    return data as T;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Cloud AI request timed out. Please retry.');
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

export async function runCloudOcrAndIntelligence(
  imageDataUrl: string
): Promise<CloudOcrResult> {
  const optimized = await optimizeImageForCloudUpload(imageDataUrl);
  return postJson<CloudOcrResult>('/api/ai/ocr', { imageDataUrl: optimized });
}

export async function runCloudSummary(text: string, title: string): Promise<{
  summary: string;
  keyPoints: string[];
  actionItems: string[];
}> {
  return postJson('/api/ai/summarize', { text, title });
}

export async function runCloudTranslate(
  text: string,
  targetLanguage: string
): Promise<{ translatedText: string; detectedSourceLanguage: string }> {
  return postJson('/api/ai/translate', { text, targetLanguage });
}

export async function runCloudExtractTables(
  text: string,
  imageDataUrl?: string
): Promise<{ tables: TableData[] }> {
  const optimized = imageDataUrl ? await optimizeImageForCloudUpload(imageDataUrl) : undefined;
  return postJson('/api/ai/extract-table', { text, imageDataUrl: optimized });
}

export async function runCloudDocumentQa(
  question: string,
  documentTitle: string,
  documentText: string,
  history: { role: 'user' | 'assistant'; text: string }[]
): Promise<{ answer: string; citations: string[] }> {
  return postJson('/api/ai/qa', { question, documentTitle, documentText, history });
}
