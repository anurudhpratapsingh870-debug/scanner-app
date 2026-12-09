import {
  configure,
  Uint8ArrayReader,
  Uint8ArrayWriter,
  ZipWriter,
} from '@zip.js/zip.js';
import type { DocumentRecord, PdfQualityPreset } from '../types/document';
import { buildPdfFromDocument } from '../pdf/pdfEngine';
import { hydrateDocumentPages } from '../storage/documentDb';

// Run zip.js inline without spawning extra worker scripts so it works reliably
// across Vite production builds, iframes, and Node unit tests.
configure({ useWebWorkers: false });

export type ZipEncryptionMode = 'aes256' | 'zipcrypto';

export interface ZipArchiveEntry {
  filename: string;
  data: Uint8Array;
}

export interface EncryptedZipOptions {
  password: string;
  encryptionMode?: ZipEncryptionMode;
  level?: number;
}

export interface BulkDocumentsZipOptions extends EncryptedZipOptions {
  quality?: PdfQualityPreset;
  includeSearchableOcr?: boolean;
  onProgress?: (current: number, total: number, docTitle: string) => void;
}

/**
 * Validates the archive password & confirmation before creating an encrypted ZIP.
 * Returns an error message string if invalid, or null if valid.
 */
export function validateZipExportPassword(
  password: string,
  confirmPassword: string
): string | null {
  if (!password) {
    return 'Enter a password to encrypt the ZIP archive.';
  }
  if (password.length < 4) {
    return 'Password must be at least 4 characters long.';
  }
  if (password !== confirmPassword) {
    return 'Passwords do not match.';
  }
  return null;
}

/**
 * Sanitizes a document title into a safe, flat ZIP entry filename (no path traversal)
 * and appends a numeric suffix if another selected document shares the same name.
 */
export function sanitizeArchiveEntryName(
  rawTitle: string,
  usedNames: Set<string>,
  extension = '.pdf'
): string {
  const safeExt = extension.startsWith('.') ? extension : `.${extension}`;
  // Strip path separators, null bytes, traversal dots, and unsafe filesystem chars
  let base = rawTitle
    .replace(/[\0-\x1F\x7F]/g, '')
    .replace(/[\\/]+/g, '_')
    .replace(/\.\.+/g, '.')
    .replace(/[<>:"|?*]/g, '_')
    .trim();

  if (base.toLowerCase().endsWith(safeExt.toLowerCase())) {
    base = base.slice(0, -safeExt.length).trim();
  }
  base = base.replace(/^\.+/, '').replace(/\.+$/, '').trim();
  if (!base) {
    base = 'Document';
  }
  if (base.length > 100) {
    base = base.slice(0, 100).trim();
  }

  let candidate = `${base}${safeExt}`;
  let counter = 2;
  while (usedNames.has(candidate.toLowerCase())) {
    candidate = `${base} (${counter})${safeExt}`;
    counter++;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

/**
 * Creates a standards-compliant password-protected ZIP archive (WinZip AES-256 by default,
 * or ZipCrypto legacy compatibility mode) from raw binary file entries.
 */
export async function buildEncryptedZipFromEntries(
  entries: ZipArchiveEntry[],
  options: EncryptedZipOptions
): Promise<Uint8Array> {
  if (entries.length === 0) {
    throw new Error('Select at least one file to include in the ZIP archive.');
  }
  if (!options.password || options.password.length < 4) {
    throw new Error('Password must be at least 4 characters long.');
  }

  const encryptionMode: ZipEncryptionMode = options.encryptionMode ?? 'aes256';
  const useZipCrypto = encryptionMode === 'zipcrypto';
  const compressionLevel = options.level ?? 6;

  const writer = new ZipWriter(new Uint8ArrayWriter(), {
    password: options.password,
    zipCrypto: useZipCrypto,
    encryptionStrength: useZipCrypto ? undefined : 3, // 3 = AES-256
    level: compressionLevel,
  });

  const usedNames = new Set<string>();
  for (const entry of entries) {
    const extMatch = entry.filename.match(/(\.[a-z0-9]{1,8})$/i);
    const ext = extMatch ? extMatch[1] : '.bin';
    const safeName = sanitizeArchiveEntryName(entry.filename, usedNames, ext);
    await writer.add(safeName, new Uint8ArrayReader(entry.data), {
      password: options.password,
      zipCrypto: useZipCrypto,
      encryptionStrength: useZipCrypto ? undefined : 3,
      level: compressionLevel,
    });
  }

  return await writer.close();
}

/**
 * Hydrates full-resolution pages for each selected document, builds searchable PDFs,
 * and packages them into a single password-protected ZIP archive.
 */
export async function buildPasswordProtectedDocumentsZip(
  documents: DocumentRecord[],
  options: BulkDocumentsZipOptions
): Promise<{ zipBytes: Uint8Array; fileCount: number; entryNames: string[] }> {
  if (documents.length === 0) {
    throw new Error('Select at least one document to export.');
  }

  const quality: PdfQualityPreset = options.quality ?? 'balanced';
  const includeSearchableOcr = options.includeSearchableOcr ?? true;
  const usedNames = new Set<string>();
  const entries: ZipArchiveEntry[] = [];
  const entryNames: string[] = [];

  for (let i = 0; i < documents.length; i++) {
    const rawDoc = documents[i];
    options.onProgress?.(i + 1, documents.length, rawDoc.title);
    const hydrated = await hydrateDocumentPages(rawDoc);
    const pdfBytes = await buildPdfFromDocument(hydrated, {
      quality,
      pageSize: 'A4',
      searchableOcrLayer: includeSearchableOcr,
      includePageNumbers: true,
      flattenAnnotations: true,
      smartMonochrome: true,
    });
    const entryName = sanitizeArchiveEntryName(hydrated.title, usedNames, '.pdf');
    entries.push({ filename: entryName, data: pdfBytes });
    entryNames.push(entryName);
  }

  const zipBytes = await buildEncryptedZipFromEntries(entries, {
    password: options.password,
    encryptionMode: options.encryptionMode ?? 'aes256',
    level: options.level ?? 6,
  });

  return {
    zipBytes,
    fileCount: entries.length,
    entryNames,
  };
}
