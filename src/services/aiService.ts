import type {
  DocumentType,
  FormFieldItem,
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
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({ error: 'Invalid server response' }));
  if (!res.ok) {
    throw new Error(data.error || `Request failed with status ${res.status}`);
  }
  return data as T;
}

export async function runCloudOcrAndIntelligence(
  imageDataUrl: string
): Promise<CloudOcrResult> {
  return postJson<CloudOcrResult>('/api/ai/ocr', { imageDataUrl });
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
  return postJson('/api/ai/extract-table', { text, imageDataUrl });
}

export async function runCloudDocumentQa(
  question: string,
  documentTitle: string,
  documentText: string,
  history: { role: 'user' | 'assistant'; text: string }[]
): Promise<{ answer: string; citations: string[] }> {
  return postJson('/api/ai/qa', { question, documentTitle, documentText, history });
}
