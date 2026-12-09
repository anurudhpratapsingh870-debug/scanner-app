import {
  DEFAULT_COLOR_TAGS,
  type DocumentRecord,
  type SignatureAsset,
  type UserSettings,
  type VaultEntry,
} from '../types/document';
import { createInitialSeedDocuments } from './seedDocuments';

const DB_NAME = 'nova_scan_db';
const DB_VERSION = 2;
const STORE_DOCS = 'documents';
const STORE_PAGE_BLOBS = 'page_blobs';
const STORE_VAULT = 'vault_entries';
const STORE_SIGNATURES = 'signatures';
const SETTINGS_KEY = 'nova_scan_settings_v1';
const SEEDED_KEY = 'nova_scan_seeded_v1';

export const ARCHIVAL_IMPORT_MAX_DIM = 2600; // ~300 DPI A4 ceiling
export const COVER_THUMB_MAX_DIM = 360;

interface PageBlobRecord {
  key: string; // `${docId}:${pageId}:orig` | `${docId}:${pageId}:proc`
  docId: string;
  blob: Blob;
}

export class StorageQuotaError extends Error {
  readonly code = 'STORAGE_QUOTA_EXCEEDED' as const;
  constructor(
    message = 'Browser storage quota is full. Empty Trash, clean orphan blobs, or export a backup to free space.'
  ) {
    super(message);
    this.name = 'StorageQuotaError';
  }
}

export interface StorageQuotaHealth {
  supported: boolean;
  usageBytes: number;
  quotaBytes: number;
  percentUsed: number;
  persisted: boolean;
  warningLevel: 'ok' | 'high' | 'critical';
}

function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; code?: number; message?: string };
  return (
    e.name === 'QuotaExceededError' ||
    e.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    e.code === 22 ||
    e.code === 1014 ||
    /quota/i.test(e.message || '')
  );
}

/**
 * Pure helper returning all `page_blobs` keys that no longer belong to any live document/page.
 */
export function findOrphanBlobKeys(
  docs: Pick<DocumentRecord, 'id' | 'pages'>[],
  blobKeys: string[]
): string[] {
  const validKeys = new Set<string>();
  for (const doc of docs) {
    for (const page of doc.pages) {
      validKeys.add(`${doc.id}:${page.id}:orig`);
      validKeys.add(`${doc.id}:${page.id}:proc`);
    }
  }
  return blobKeys.filter((k) => !validKeys.has(k));
}

export const DEFAULT_SETTINGS: UserSettings = {
  theme: 'light',
  defaultFilter: 'document',
  autoCaptureEnabled: true,
  autoEnhanceOnImport: true,
  cloudAiConsent: false,
  offlineOnlyMode: false,
  subscriptionTier: 'premium', // Default to Pro trial so all capabilities can be evaluated; user can toggle Standard vs Pro in Profile
  vaultConfigured: false,
  customTags: DEFAULT_COLOR_TAGS,
  usage: {
    cloudOcrCallsThisMonth: 0,
    aiAssistantQueriesThisMonth: 0,
    pdfsExportedThisMonth: 0,
  },
};

export function dataUrlToBlob(dataUrl: string): Blob {
  const [header, base64 = ''] = dataUrl.split(',');
  const mimeMatch = header.match(/data:([^;]+);base64/);
  const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read page blob'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Generates a lightweight cover thumbnail (<=360px JPEG, ~8-15KB) for fast Home & Library grids
 * so startup memory stays tiny even with 100+ scanned documents.
 */
export async function buildCoverThumbnail(
  dataUrl: string,
  maxDim = COVER_THUMB_MAX_DIM
): Promise<string> {
  if (!dataUrl || typeof document === 'undefined') return dataUrl;
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = dataUrl;
    });
    const srcW = img.naturalWidth || img.width;
    const srcH = img.naturalHeight || img.height;
    if (!srcW || !srcH) return dataUrl;
    const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
    const w = Math.max(40, Math.round(srcW * scale));
    const h = Math.max(40, Math.round(srcH * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return dataUrl;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const thumb = canvas.toDataURL('image/jpeg', 0.74);
    canvas.width = 0;
    canvas.height = 0;
    return thumb;
  } catch {
    return dataUrl;
  }
}

/**
 * Caps imported 12MP-48MP phone photos to a sane 300-DPI A4 archival ceiling (2600px long edge)
 * before storing in IndexedDB so raw camera imports never bloat memory or disk.
 */
export async function capImageDataUrlToArchivalDpi(
  dataUrl: string,
  maxDim = ARCHIVAL_IMPORT_MAX_DIM
): Promise<{ dataUrl: string; width: number; height: number; wasDownscaled: boolean }> {
  if (typeof document === 'undefined') {
    return { dataUrl, width: 1200, height: 1600, wasDownscaled: false };
  }
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = reject;
    el.src = dataUrl;
  });
  const srcW = img.naturalWidth || img.width || 1200;
  const srcH = img.naturalHeight || img.height || 1600;
  const longest = Math.max(srcW, srcH);

  if (longest <= maxDim) {
    return { dataUrl, width: srcW, height: srcH, wasDownscaled: false };
  }

  const scale = maxDim / longest;
  const w = Math.max(100, Math.round(srcW * scale));
  const h = Math.max(100, Math.round(srcH * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return { dataUrl, width: srcW, height: srcH, wasDownscaled: false };
  }
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  const capped = canvas.toDataURL('image/jpeg', 0.92);
  canvas.width = 0;
  canvas.height = 0;
  return { dataUrl: capped, width: w, height: h, wasDownscaled: true };
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_DOCS)) {
        db.createObjectStore(STORE_DOCS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_PAGE_BLOBS)) {
        const blobStore = db.createObjectStore(STORE_PAGE_BLOBS, { keyPath: 'key' });
        blobStore.createIndex('by_doc', 'docId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_VAULT)) {
        db.createObjectStore(STORE_VAULT, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_SIGNATURES)) {
        db.createObjectStore(STORE_SIGNATURES, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function withStore<T>(
  storeName: string,
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    const req = fn(store);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    tx.oncomplete = () => db.close();
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

/**
 * Checks whether a DocumentRecord still needs its full-resolution page blobs hydrated from IndexedDB.
 */
export function isDocumentDehydrated(doc: DocumentRecord): boolean {
  return doc.pages.some((p) => !p.originalDataUrl || !p.processedDataUrl);
}

/**
 * Loads lightweight document metadata + 360px cover thumbnails at startup so 100+ page libraries
 * open instantly with minimal JS heap memory. Full-resolution binary Blobs hydrate on demand.
 */
export async function loadAllDocuments(): Promise<DocumentRecord[]> {
  if (typeof indexedDB === 'undefined') {
    return createInitialSeedDocuments();
  }
  const existing = await withStore<DocumentRecord[]>(STORE_DOCS, 'readonly', (s) => s.getAll());
  if (existing.length === 0 && !localStorage.getItem(SEEDED_KEY)) {
    const seeds = createInitialSeedDocuments();
    for (const doc of seeds) {
      await saveDocument(doc);
    }
    localStorage.setItem(SEEDED_KEY, '1');
    return seeds.sort((a, b) => b.updatedAt - a.updatedAt);
  }
  return existing.sort((a, b) => b.updatedAt - a.updatedAt);
}

/**
 * Saves a DocumentRecord by storing full-resolution page images as binary Blobs in `page_blobs`
 * (eliminating 33% base64 overhead and preventing startup RAM spikes) and writing a compact
 * metadata + 360px thumbnail record into `documents`.
 */
export async function saveDocument(doc: DocumentRecord): Promise<void> {
  if (typeof indexedDB === 'undefined') return;

  const coverSource = doc.pages[0]?.processedDataUrl || doc.pages[0]?.originalDataUrl || '';
  const thumbnailDataUrl =
    coverSource && coverSource.length > 24_000
      ? await buildCoverThumbnail(coverSource)
      : doc.thumbnailDataUrl || coverSource;

  const blobRecords: PageBlobRecord[] = [];
  for (const page of doc.pages) {
    if (page.originalDataUrl && page.originalDataUrl.startsWith('data:')) {
      blobRecords.push({
        key: `${doc.id}:${page.id}:orig`,
        docId: doc.id,
        blob: dataUrlToBlob(page.originalDataUrl),
      });
    }
    if (page.processedDataUrl && page.processedDataUrl.startsWith('data:')) {
      blobRecords.push({
        key: `${doc.id}:${page.id}:proc`,
        docId: doc.id,
        blob: dataUrlToBlob(page.processedDataUrl),
      });
    }
  }

  // Strip heavy base64 strings from the lightweight documents store; keep thumbnail on page 0 for instant cards
  const lightweightDoc: DocumentRecord = {
    ...doc,
    thumbnailDataUrl,
    pages: doc.pages.map((p, idx) => ({
      ...p,
      originalDataUrl: '',
      processedDataUrl: idx === 0 ? thumbnailDataUrl : '',
    })),
  };

  const validKeysForDoc = new Set<string>();
  for (const page of doc.pages) {
    validKeysForDoc.add(`${doc.id}:${page.id}:orig`);
    validKeysForDoc.add(`${doc.id}:${page.id}:proc`);
  }

  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_DOCS, STORE_PAGE_BLOBS], 'readwrite');
    const docsStore = tx.objectStore(STORE_DOCS);
    const blobStore = tx.objectStore(STORE_PAGE_BLOBS);

    // Automatically prune stale blobs belonging to deleted pages of this document
    const existingKeysReq = blobStore.index('by_doc').getAllKeys(doc.id);
    existingKeysReq.onsuccess = () => {
      for (const existingKey of existingKeysReq.result) {
        const keyStr = String(existingKey);
        if (!validKeysForDoc.has(keyStr)) {
          blobStore.delete(existingKey);
        }
      }
    };

    for (const rec of blobRecords) {
      blobStore.put(rec);
    }
    docsStore.put(lightweightDoc);

    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onabort = () => {
      db.close();
      reject(isQuotaExceededError(tx.error) ? new StorageQuotaError() : tx.error ?? new Error('Storage transaction aborted'));
    };
    tx.onerror = () => {
      db.close();
      reject(isQuotaExceededError(tx.error) ? new StorageQuotaError() : tx.error);
    };
  });
}

/**
 * Scans IndexedDB `page_blobs` against all live `documents` and removes any orphaned binary blobs
 * left behind by aborted imports or deleted pages, reporting exact count & bytes reclaimed.
 */
export async function cleanupOrphanPageBlobs(): Promise<{
  removedCount: number;
  freedBytes: number;
}> {
  if (typeof indexedDB === 'undefined') {
    return { removedCount: 0, freedBytes: 0 };
  }
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_DOCS, STORE_PAGE_BLOBS], 'readwrite');
    const docsStore = tx.objectStore(STORE_DOCS);
    const blobStore = tx.objectStore(STORE_PAGE_BLOBS);

    let removedCount = 0;
    let freedBytes = 0;

    const docsReq = docsStore.getAll();
    docsReq.onsuccess = () => {
      const docs = (docsReq.result as DocumentRecord[]) || [];
      const blobsReq = blobStore.getAll();
      blobsReq.onsuccess = () => {
        const blobs = (blobsReq.result as PageBlobRecord[]) || [];
        const orphanSet = new Set(
          findOrphanBlobKeys(
            docs,
            blobs.map((b) => b.key)
          )
        );
        for (const rec of blobs) {
          if (orphanSet.has(rec.key)) {
            removedCount++;
            freedBytes += rec.blob?.size ?? 0;
            blobStore.delete(rec.key);
          }
        }
      };
    };

    tx.oncomplete = () => {
      db.close();
      resolve({ removedCount, freedBytes });
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

/**
 * Reports browser IndexedDB storage usage, quota ceiling, and persistent storage status.
 */
export async function getStorageQuotaHealth(): Promise<StorageQuotaHealth> {
  if (typeof navigator === 'undefined' || !navigator.storage?.estimate) {
    return {
      supported: false,
      usageBytes: 0,
      quotaBytes: 0,
      percentUsed: 0,
      persisted: false,
      warningLevel: 'ok',
    };
  }
  try {
    const [est, persisted] = await Promise.all([
      navigator.storage.estimate(),
      navigator.storage.persisted ? navigator.storage.persisted() : Promise.resolve(false),
    ]);
    const usageBytes = est.usage ?? 0;
    const quotaBytes = est.quota ?? 0;
    const percentUsed = quotaBytes > 0 ? Math.min(100, (usageBytes / quotaBytes) * 100) : 0;
    const warningLevel: StorageQuotaHealth['warningLevel'] =
      percentUsed >= 85 ? 'critical' : percentUsed >= 65 ? 'high' : 'ok';
    return {
      supported: true,
      usageBytes,
      quotaBytes,
      percentUsed,
      persisted,
      warningLevel,
    };
  } catch {
    return {
      supported: false,
      usageBytes: 0,
      quotaBytes: 0,
      percentUsed: 0,
      persisted: false,
      warningLevel: 'ok',
    };
  }
}

export async function requestPersistentStorage(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.storage?.persist) return false;
  try {
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

/**
 * Hydrates full-resolution original & processed page data from binary `page_blobs` on demand
 * (called when opening a document in the Editor, exporting/compressing PDFs, or moving to Vault).
 */
export async function hydrateDocumentPages(doc: DocumentRecord): Promise<DocumentRecord> {
  if (typeof indexedDB === 'undefined' || !isDocumentDehydrated(doc)) {
    return doc;
  }

  const db = await openDatabase();
  const records = await new Promise<PageBlobRecord[]>((resolve, reject) => {
    const tx = db.transaction(STORE_PAGE_BLOBS, 'readonly');
    const store = tx.objectStore(STORE_PAGE_BLOBS);
    const index = store.index('by_doc');
    const req = index.getAll(doc.id);
    req.onsuccess = () => resolve((req.result as PageBlobRecord[]) || []);
    req.onerror = () => reject(req.error);
    tx.oncomplete = () => db.close();
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });

  if (records.length === 0) {
    return doc;
  }

  const map = new Map<string, Blob>();
  for (const r of records) {
    map.set(r.key, r.blob);
  }

  const hydratedPages = await Promise.all(
    doc.pages.map(async (page) => {
      const origBlob = map.get(`${doc.id}:${page.id}:orig`);
      const procBlob = map.get(`${doc.id}:${page.id}:proc`);
      const origUrl = origBlob
        ? await blobToDataUrl(origBlob)
        : page.originalDataUrl || page.processedDataUrl;
      const procUrl = procBlob
        ? await blobToDataUrl(procBlob)
        : page.processedDataUrl || origUrl;
      return {
        ...page,
        originalDataUrl: origUrl,
        processedDataUrl: procUrl,
      };
    })
  );

  return {
    ...doc,
    pages: hydratedPages,
  };
}

export async function deleteDocumentPermanently(id: string): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_DOCS, STORE_PAGE_BLOBS], 'readwrite');
    tx.objectStore(STORE_DOCS).delete(id);
    const blobStore = tx.objectStore(STORE_PAGE_BLOBS);
    const idx = blobStore.index('by_doc');
    const keyReq = idx.getAllKeys(id);
    keyReq.onsuccess = () => {
      for (const k of keyReq.result) {
        blobStore.delete(k);
      }
    };
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export async function loadVaultEntries(): Promise<VaultEntry[]> {
  if (typeof indexedDB === 'undefined') return [];
  const entries = await withStore<VaultEntry[]>(STORE_VAULT, 'readonly', (s) => s.getAll());
  return entries.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function saveVaultEntry(entry: VaultEntry): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  await withStore(STORE_VAULT, 'readwrite', (s) => s.put(entry));
}

export async function deleteVaultEntry(id: string): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  await withStore(STORE_VAULT, 'readwrite', (s) => s.delete(id));
}

export async function loadSignatures(): Promise<SignatureAsset[]> {
  if (typeof indexedDB === 'undefined') return [];
  const items = await withStore<SignatureAsset[]>(STORE_SIGNATURES, 'readonly', (s) => s.getAll());
  return items.sort((a, b) => b.createdAt - a.createdAt);
}

export async function saveSignature(sig: SignatureAsset): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  await withStore(STORE_SIGNATURES, 'readwrite', (s) => s.put(sig));
}

export async function deleteSignature(id: string): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  await withStore(STORE_SIGNATURES, 'readwrite', (s) => s.delete(id));
}

export async function clearAllLibraryData(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(
      [STORE_DOCS, STORE_PAGE_BLOBS, STORE_VAULT, STORE_SIGNATURES],
      'readwrite'
    );
    tx.objectStore(STORE_DOCS).clear();
    tx.objectStore(STORE_PAGE_BLOBS).clear();
    tx.objectStore(STORE_VAULT).clear();
    tx.objectStore(STORE_SIGNATURES).clear();
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export function loadSettings(): UserSettings {
  if (typeof localStorage === 'undefined') return DEFAULT_SETTINGS;
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<UserSettings>;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      customTags:
        Array.isArray(parsed.customTags) && parsed.customTags.length > 0
          ? parsed.customTags
          : DEFAULT_COLOR_TAGS,
      usage: { ...DEFAULT_SETTINGS.usage, ...(parsed.usage ?? {}) },
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(settings: UserSettings): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
