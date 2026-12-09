import {
  configure,
  TextReader,
  TextWriter,
  Uint8ArrayReader,
  Uint8ArrayWriter,
  ZipReader,
  ZipWriter,
} from '@zip.js/zip.js';
import type {
  DocumentRecord,
  SignatureAsset,
  UserSettings,
  VaultEntry,
} from '../types/document';
import {
  clearAllLibraryData,
  hydrateDocumentPages,
  loadAllDocuments,
  loadSettings,
  loadSignatures,
  loadVaultEntries,
  saveDocument,
  saveSettings,
  saveSignature,
  saveVaultEntry,
} from './documentDb';

configure({ useWebWorkers: false });

export const BACKUP_FORMAT_VERSION = 1;

interface BackupBlobRef {
  path: string;
  mime: string;
}

interface SerializedPageRecord {
  id: string;
  pageNumber: number;
  width: number;
  height: number;
  quad: DocumentRecord['pages'][number]['quad'];
  edgeCurves?: DocumentRecord['pages'][number]['edgeCurves'];
  spineStretch?: number;
  spineSide?: DocumentRecord['pages'][number]['spineSide'];
  rotation: DocumentRecord['pages'][number]['rotation'];
  filter: DocumentRecord['pages'][number]['filter'];
  adjustments: DocumentRecord['pages'][number]['adjustments'];
  ocrText: string;
  annotations: DocumentRecord['pages'][number]['annotations'];
  bookmarked?: boolean;
  createdAt: number;
  origBlob?: BackupBlobRef;
  procBlob?: BackupBlobRef;
}

interface SerializedDocumentRecord extends Omit<DocumentRecord, 'pages' | 'thumbnailDataUrl'> {
  pages: SerializedPageRecord[];
  thumbBlob?: BackupBlobRef;
}

interface LibraryBackupManifest {
  version: number;
  app: 'NOVA SCAN';
  exportedAt: string;
  settings: UserSettings;
  signatures: SignatureAsset[];
  vaultEntries: VaultEntry[];
  documents: SerializedDocumentRecord[];
}

export interface ParsedLibraryBackup {
  exportedAt: string;
  settings: Partial<UserSettings>;
  signatures: SignatureAsset[];
  vaultEntries: VaultEntry[];
  documents: DocumentRecord[];
}

function parseDataUrlToBytes(dataUrl: string): { mime: string; bytes: Uint8Array } | null {
  if (!dataUrl || !dataUrl.startsWith('data:')) return null;
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) return null;
  const header = dataUrl.slice(0, commaIdx);
  const base64 = dataUrl.slice(commaIdx + 1);
  const mimeMatch = header.match(/^data:([^;]+);base64$/i);
  const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return { mime, bytes };
}

function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

/**
 * Exports the complete offline NOVA SCAN library (documents with binary page images,
 * custom color tags, settings, signatures, and encrypted vault entries) into a portable
 * `.novascan.zip` archive.
 */
export async function exportLibraryBackupZip(payload: {
  documents: DocumentRecord[];
  settings: UserSettings;
  signatures: SignatureAsset[];
  vaultEntries: VaultEntry[];
  onProgress?: (label: string) => void;
}): Promise<{ zipBytes: Uint8Array; docCount: number; pageCount: number }> {
  const writer = new ZipWriter(new Uint8ArrayWriter(), { level: 5 });
  const serializedDocs: SerializedDocumentRecord[] = [];
  let totalPages = 0;

  for (let i = 0; i < payload.documents.length; i++) {
    const rawDoc = payload.documents[i];
    payload.onProgress?.(`Packing ${i + 1} of ${payload.documents.length}: ${rawDoc.title}`);
    const hydrated = await hydrateDocumentPages(rawDoc);
    const safeDocId = hydrated.id.replace(/[^a-zA-Z0-9_-]/g, '_');

    let thumbBlob: BackupBlobRef | undefined;
    if (hydrated.thumbnailDataUrl) {
      const parsedThumb = parseDataUrlToBytes(hydrated.thumbnailDataUrl);
      if (parsedThumb) {
        const path = `blobs/${safeDocId}/thumb.bin`;
        await writer.add(path, new Uint8ArrayReader(parsedThumb.bytes), { level: 0 });
        thumbBlob = { path, mime: parsedThumb.mime };
      }
    }

    const serializedPages: SerializedPageRecord[] = [];
    for (const page of hydrated.pages) {
      totalPages++;
      const safePageId = page.id.replace(/[^a-zA-Z0-9_-]/g, '_');
      let origBlob: BackupBlobRef | undefined;
      let procBlob: BackupBlobRef | undefined;

      const parsedOrig = parseDataUrlToBytes(page.originalDataUrl);
      if (parsedOrig) {
        const path = `blobs/${safeDocId}/${safePageId}_orig.bin`;
        await writer.add(path, new Uint8ArrayReader(parsedOrig.bytes), { level: 0 });
        origBlob = { path, mime: parsedOrig.mime };
      }

      if (page.processedDataUrl && page.processedDataUrl === page.originalDataUrl && origBlob) {
        procBlob = origBlob;
      } else {
        const parsedProc = parseDataUrlToBytes(page.processedDataUrl);
        if (parsedProc) {
          const path = `blobs/${safeDocId}/${safePageId}_proc.bin`;
          await writer.add(path, new Uint8ArrayReader(parsedProc.bytes), { level: 0 });
          procBlob = { path, mime: parsedProc.mime };
        }
      }

      const { originalDataUrl: _o, processedDataUrl: _p, ...pageMeta } = page;
      serializedPages.push({
        ...pageMeta,
        origBlob,
        procBlob,
      });
    }

    const { pages: _pages, thumbnailDataUrl: _t, ...docMeta } = hydrated;
    serializedDocs.push({
      ...docMeta,
      pages: serializedPages,
      thumbBlob,
    });
  }

  const manifest: LibraryBackupManifest = {
    version: BACKUP_FORMAT_VERSION,
    app: 'NOVA SCAN',
    exportedAt: new Date().toISOString(),
    settings: payload.settings,
    signatures: payload.signatures,
    vaultEntries: payload.vaultEntries,
    documents: serializedDocs,
  };

  payload.onProgress?.('Finalizing backup archive…');
  await writer.add('manifest.json', new TextReader(JSON.stringify(manifest)), { level: 6 });
  const zipBytes = await writer.close();

  return {
    zipBytes,
    docCount: serializedDocs.length,
    pageCount: totalPages,
  };
}

/**
 * Parses and validates a `.novascan.zip` archive into hydrated DocumentRecords, settings,
 * signatures, and vault entries.
 */
export async function parseLibraryBackupZip(zipBytes: Uint8Array): Promise<ParsedLibraryBackup> {
  const reader = new ZipReader(new Uint8ArrayReader(zipBytes));
  try {
    const entries = await reader.getEntries();
    const entryMap = new Map(entries.map((e) => [e.filename, e]));
    const manifestEntry = entryMap.get('manifest.json');
    if (!manifestEntry || manifestEntry.directory) {
      throw new Error('Invalid backup archive: missing manifest.json.');
    }

    const manifestJson = await manifestEntry.getData(new TextWriter());
    const manifest = JSON.parse(manifestJson) as Partial<LibraryBackupManifest>;

    if (
      manifest.app !== 'NOVA SCAN' ||
      typeof manifest.version !== 'number' ||
      !Array.isArray(manifest.documents)
    ) {
      throw new Error('Unrecognized backup format. Select a valid .novascan.zip archive.');
    }

    const readBlobAsDataUrl = async (ref?: BackupBlobRef): Promise<string> => {
      if (!ref?.path) return '';
      const fileEntry = entryMap.get(ref.path);
      if (!fileEntry || fileEntry.directory) return '';
      const bytes = await fileEntry.getData(new Uint8ArrayWriter());
      return bytesToDataUrl(bytes, ref.mime || 'image/jpeg');
    };

    const documents: DocumentRecord[] = [];
    for (const sdoc of manifest.documents) {
      const thumbnailDataUrl = await readBlobAsDataUrl(sdoc.thumbBlob);
      const pages = [];
      for (const spage of sdoc.pages ?? []) {
        const origUrl = await readBlobAsDataUrl(spage.origBlob);
        const procUrl =
          spage.procBlob && spage.origBlob && spage.procBlob.path === spage.origBlob.path
            ? origUrl
            : await readBlobAsDataUrl(spage.procBlob);
        const { origBlob: _ob, procBlob: _pb, ...restPage } = spage;
        pages.push({
          ...restPage,
          originalDataUrl: origUrl || procUrl,
          processedDataUrl: procUrl || origUrl,
        });
      }
      const { thumbBlob: _tb, pages: _sp, ...restDoc } = sdoc;
      documents.push({
        ...restDoc,
        thumbnailDataUrl: thumbnailDataUrl || pages[0]?.processedDataUrl || '',
        pages,
      });
    }

    return {
      exportedAt: manifest.exportedAt ?? new Date().toISOString(),
      settings: manifest.settings ?? {},
      signatures: Array.isArray(manifest.signatures) ? manifest.signatures : [],
      vaultEntries: Array.isArray(manifest.vaultEntries) ? manifest.vaultEntries : [],
      documents,
    };
  } finally {
    await reader.close();
  }
}

/**
 * Restores a parsed backup archive into IndexedDB v2 + localStorage using either
 * 'merge' (keeps existing items and upserts archived ones) or 'replace' (clean slate).
 */
export async function restoreLibraryFromBackup(
  backup: ParsedLibraryBackup,
  mode: 'merge' | 'replace'
): Promise<{
  documents: DocumentRecord[];
  settings: UserSettings;
  signatures: SignatureAsset[];
  vaultEntries: VaultEntry[];
}> {
  if (mode === 'replace') {
    await clearAllLibraryData();
  }

  for (const doc of backup.documents) {
    await saveDocument(doc);
  }
  for (const sig of backup.signatures) {
    await saveSignature(sig);
  }
  for (const entry of backup.vaultEntries) {
    await saveVaultEntry(entry);
  }

  const currentSettings = loadSettings();
  const mergedCustomTags =
    mode === 'replace' && backup.settings.customTags
      ? backup.settings.customTags
      : (() => {
          const map = new Map(
            (currentSettings.customTags ?? []).map((t) => [t.id, t])
          );
          for (const t of backup.settings.customTags ?? []) {
            map.set(t.id, t);
          }
          return Array.from(map.values());
        })();

  const nextSettings: UserSettings = {
    ...currentSettings,
    ...(mode === 'replace' ? backup.settings : {}),
    customTags: mergedCustomTags,
  };
  saveSettings(nextSettings);

  const [documents, vaultEntries, signatures] = await Promise.all([
    loadAllDocuments(),
    loadVaultEntries(),
    loadSignatures(),
  ]);

  return { documents, settings: nextSettings, signatures, vaultEntries };
}
