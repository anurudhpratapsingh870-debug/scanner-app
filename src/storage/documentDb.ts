import type {
  DocumentRecord,
  SignatureAsset,
  UserSettings,
  VaultEntry,
} from '../types/document';
import { createInitialSeedDocuments } from './seedDocuments';

const DB_NAME = 'nova_scan_db';
const DB_VERSION = 1;
const STORE_DOCS = 'documents';
const STORE_VAULT = 'vault_entries';
const STORE_SIGNATURES = 'signatures';
const SETTINGS_KEY = 'nova_scan_settings_v1';
const SEEDED_KEY = 'nova_scan_seeded_v1';

export const DEFAULT_SETTINGS: UserSettings = {
  theme: 'light',
  defaultFilter: 'document',
  autoCaptureEnabled: true,
  autoEnhanceOnImport: true,
  cloudAiConsent: false,
  offlineOnlyMode: false,
  subscriptionTier: 'premium', // Default to Pro trial so all capabilities can be evaluated; user can toggle Standard vs Pro in Profile
  vaultConfigured: false,
  usage: {
    cloudOcrCallsThisMonth: 0,
    aiAssistantQueriesThisMonth: 0,
    pdfsExportedThisMonth: 0,
  },
};

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_DOCS)) {
        db.createObjectStore(STORE_DOCS, { keyPath: 'id' });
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

export async function saveDocument(doc: DocumentRecord): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  await withStore(STORE_DOCS, 'readwrite', (s) => s.put(doc));
}

export async function deleteDocumentPermanently(id: string): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  await withStore(STORE_DOCS, 'readwrite', (s) => s.delete(id));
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

export function loadSettings(): UserSettings {
  if (typeof localStorage === 'undefined') return DEFAULT_SETTINGS;
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<UserSettings>;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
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
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
