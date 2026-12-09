import React, { useEffect, useState } from 'react';
import {
  Eye,
  EyeOff,
  FileArchive,
  FileText,
  Lock,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { DocumentRecord, PdfQualityPreset } from '../types/document';
import {
  buildPasswordProtectedDocumentsZip,
  validateZipExportPassword,
  type ZipEncryptionMode,
} from '../export/encryptedZipExporter';
import { triggerFileDownload } from '../pdf/pdfEngine';
import { formatBytes } from '../storage/documentDb';

interface BulkEncryptedZipModalProps {
  documents: DocumentRecord[];
  onClose: () => void;
  onExportComplete: (summary: {
    filename: string;
    fileCount: number;
    byteLength: number;
    encryptionMode: ZipEncryptionMode;
  }) => void;
}

export const BulkEncryptedZipModal: React.FC<BulkEncryptedZipModalProps> = ({
  documents,
  onClose,
  onExportComplete,
}) => {
  const defaultArchiveBase =
    documents.length === 1
      ? `${documents[0].title.replace(/\.pdf$/i, '')}_Protected`
      : `NovaScan_Protected_${documents.length}_Docs`;

  const [archiveName, setArchiveName] = useState(defaultArchiveBase);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [encryptionMode, setEncryptionMode] = useState<ZipEncryptionMode>('aes256');
  const [quality, setQuality] = useState<PdfQualityPreset>('balanced');
  const [includeSearchableOcr, setIncludeSearchableOcr] = useState(true);

  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [progressLabel, setProgressLabel] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onClose]);

  const passwordStrength =
    password.length === 0
      ? null
      : password.length >= 10 && /[0-9]/.test(password) && /[A-Za-z]/.test(password)
      ? { label: 'Strong', color: 'text-emerald-600 dark:text-emerald-400' }
      : password.length >= 6
      ? { label: 'Moderate', color: 'text-amber-600 dark:text-amber-400' }
      : { label: 'Short', color: 'text-red-600 dark:text-red-400' };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const validationError = validateZipExportPassword(password, confirmPassword);
    if (validationError) {
      setError(validationError);
      return;
    }

    const cleanBase = archiveName.trim().replace(/\.zip$/i, '').replace(/[\\/:*?"<>|]+/g, '_');
    if (!cleanBase) {
      setError('Enter a filename for the ZIP archive.');
      return;
    }

    setBusy(true);
    setProgressLabel(`Preparing 1 of ${documents.length}…`);
    try {
      const { zipBytes, fileCount } = await buildPasswordProtectedDocumentsZip(documents, {
        password,
        encryptionMode,
        quality,
        includeSearchableOcr,
        onProgress: (current, total, title) => {
          setProgressLabel(`Encrypting ${current} of ${total}: ${title}`);
        },
      });

      const filename = `${cleanBase}.zip`;
      triggerFileDownload(zipBytes, filename, 'application/zip');
      onExportComplete({
        filename,
        fileCount,
        byteLength: zipBytes.byteLength,
        encryptionMode,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create encrypted ZIP archive.');
    } finally {
      setBusy(false);
      setProgressLabel(null);
    }
  };

  const totalPages = documents.reduce((sum, d) => sum + d.pages.length, 0);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="bulk-zip-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="w-full max-w-lg rounded-2xl bg-white dark:bg-[#171414] border border-black/[0.08] dark:border-white/[0.1] shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-6 py-4 border-b border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[#C83E14]/10 dark:bg-[#E0531E]/20 text-[#C83E14] dark:text-[#F49342] flex items-center justify-center shrink-0">
              <FileArchive className="w-4.5 h-4.5" />
            </div>
            <div className="min-w-0">
              <h2
                id="bulk-zip-modal-title"
                className="text-base font-semibold font-display text-neutral-950 dark:text-white truncate"
              >
                Export Password-Protected ZIP
              </h2>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                {documents.length} {documents.length === 1 ? 'document' : 'documents'} · {totalPages}{' '}
                {totalPages === 1 ? 'page' : 'pages'} · Encrypted locally in browser
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label="Close encrypted ZIP export modal"
            className="p-2 rounded-lg text-neutral-500 hover:bg-neutral-100 dark:hover:bg-white/[0.06] cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4 overflow-y-auto">
          {/* Selected Documents Preview */}
          <div className="rounded-xl bg-neutral-50 dark:bg-black/30 border border-black/[0.05] dark:border-white/[0.07] p-3 max-h-28 overflow-y-auto space-y-1.5">
            {documents.map((doc) => (
              <div
                key={doc.id}
                className="flex items-center justify-between gap-2 text-xs text-neutral-700 dark:text-neutral-300"
              >
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <FileText className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
                  <span className="truncate font-medium">{doc.title}</span>
                </span>
                <span className="font-mono text-[11px] text-neutral-500 shrink-0 tabular-nums">
                  {doc.pages.length}p · {formatBytes(doc.sizeBytes)}
                </span>
              </div>
            ))}
          </div>

          {/* Archive Filename */}
          <div className="space-y-1.5">
            <label
              htmlFor="bulk-zip-filename"
              className="block text-xs font-semibold text-neutral-700 dark:text-neutral-300"
            >
              Archive Filename
            </label>
            <div className="flex items-center">
              <input
                id="bulk-zip-filename"
                type="text"
                value={archiveName}
                onChange={(e) => setArchiveName(e.target.value)}
                disabled={busy}
                className="flex-1 h-10 px-3 rounded-l-lg border border-r-0 border-black/[0.1] dark:border-white/[0.12] bg-white dark:bg-[#110F0F] text-sm text-neutral-950 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#C83E14]"
              />
              <span className="h-10 px-3 inline-flex items-center rounded-r-lg border border-black/[0.1] dark:border-white/[0.12] bg-neutral-100 dark:bg-white/[0.05] text-xs font-mono text-neutral-500 dark:text-neutral-400">
                .zip
              </span>
            </div>
          </div>

          {/* Password Inputs */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="bulk-zip-password"
                  className="block text-xs font-semibold text-neutral-700 dark:text-neutral-300"
                >
                  Archive Password
                </label>
                {passwordStrength && (
                  <span className={`text-[11px] font-medium ${passwordStrength.color}`}>
                    {passwordStrength.label}
                  </span>
                )}
              </div>
              <div className="relative">
                <input
                  id="bulk-zip-password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (error) setError(null);
                  }}
                  placeholder="Min 4 characters"
                  disabled={busy}
                  autoComplete="new-password"
                  className="w-full h-10 pl-3 pr-9 rounded-lg border border-black/[0.1] dark:border-white/[0.12] bg-white dark:bg-[#110F0F] text-sm text-neutral-950 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#C83E14]"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((s) => !s)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="bulk-zip-confirm-password"
                className="block text-xs font-semibold text-neutral-700 dark:text-neutral-300"
              >
                Confirm Password
              </label>
              <input
                id="bulk-zip-confirm-password"
                type={showPassword ? 'text' : 'password'}
                value={confirmPassword}
                onChange={(e) => {
                  setConfirmPassword(e.target.value);
                  if (error) setError(null);
                }}
                placeholder="Re-enter password"
                disabled={busy}
                autoComplete="new-password"
                className="w-full h-10 px-3 rounded-lg border border-black/[0.1] dark:border-white/[0.12] bg-white dark:bg-[#110F0F] text-sm text-neutral-950 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#C83E14]"
              />
            </div>
          </div>

          {/* Encryption Method */}
          <div className="space-y-1.5">
            <span className="block text-xs font-semibold text-neutral-700 dark:text-neutral-300">
              Encryption Standard
            </span>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setEncryptionMode('aes256')}
                className={`p-2.5 rounded-xl border text-left transition-colors cursor-pointer ${
                  encryptionMode === 'aes256'
                    ? 'border-[#C83E14] bg-[#C83E14]/[0.08] dark:bg-[#E0531E]/20'
                    : 'border-black/[0.08] dark:border-white/[0.1] hover:bg-neutral-50 dark:hover:bg-white/[0.04]'
                }`}
              >
                <div className="text-xs font-semibold text-neutral-950 dark:text-white flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-[#C83E14] dark:text-[#F49342]" />
                  AES-256 (Recommended)
                </div>
                <div className="text-[11px] text-neutral-500 dark:text-neutral-400 mt-0.5">
                  Strong WinZip AE-2 encryption
                </div>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setEncryptionMode('zipcrypto')}
                className={`p-2.5 rounded-xl border text-left transition-colors cursor-pointer ${
                  encryptionMode === 'zipcrypto'
                    ? 'border-[#C83E14] bg-[#C83E14]/[0.08] dark:bg-[#E0531E]/20'
                    : 'border-black/[0.08] dark:border-white/[0.1] hover:bg-neutral-50 dark:hover:bg-white/[0.04]'
                }`}
              >
                <div className="text-xs font-semibold text-neutral-950 dark:text-white flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 text-neutral-500" />
                  ZipCrypto (Legacy)
                </div>
                <div className="text-[11px] text-neutral-500 dark:text-neutral-400 mt-0.5">
                  Built-in OS unzip compatibility
                </div>
              </button>
            </div>
          </div>

          {/* PDF Quality & OCR Options */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <div className="space-y-1.5">
              <label
                htmlFor="bulk-zip-quality"
                className="block text-xs font-semibold text-neutral-700 dark:text-neutral-300"
              >
                PDF Quality
              </label>
              <select
                id="bulk-zip-quality"
                value={quality}
                disabled={busy}
                onChange={(e) => setQuality(e.target.value as PdfQualityPreset)}
                className="w-full h-9 px-2.5 rounded-lg border border-black/[0.1] dark:border-white/[0.12] bg-white dark:bg-[#110F0F] text-xs text-neutral-900 dark:text-white"
              >
                <option value="low">Low Size (Smallest Archive)</option>
                <option value="balanced">Balanced (Recommended)</option>
                <option value="high">High Quality (Archival)</option>
              </select>
            </div>
            <label className="flex items-center justify-between gap-2 p-2.5 rounded-lg border border-black/[0.07] dark:border-white/[0.08] self-end cursor-pointer">
              <span className="text-xs font-medium text-neutral-800 dark:text-neutral-200">
                Searchable OCR Layer
              </span>
              <input
                type="checkbox"
                checked={includeSearchableOcr}
                disabled={busy}
                onChange={(e) => setIncludeSearchableOcr(e.target.checked)}
                className="w-4 h-4 accent-[#C83E14]"
              />
            </label>
          </div>

          {error && (
            <div
              role="alert"
              className="px-3.5 py-2.5 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 text-xs font-medium text-red-700 dark:text-red-300"
            >
              {error}
            </div>
          )}

          {progressLabel && (
            <div className="px-3.5 py-2 rounded-xl bg-neutral-100 dark:bg-white/[0.06] text-xs font-medium text-neutral-700 dark:text-neutral-200 truncate">
              {progressLabel}
            </div>
          )}

          {/* Footer Actions */}
          <div className="pt-2 border-t border-black/[0.06] dark:border-white/[0.08] flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              disabled={busy}
              className="min-h-[40px] px-4 py-2 rounded-full text-xs font-medium text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-white/[0.06] cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="min-h-[40px] px-5 py-2 rounded-full bg-[#0B0B0D] dark:bg-[#E0531E] hover:bg-neutral-800 dark:hover:bg-[#C83E14] disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-2 cursor-pointer"
            >
              <Lock className="w-3.5 h-3.5" />
              {busy ? 'Encrypting ZIP…' : 'Download Encrypted ZIP'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
