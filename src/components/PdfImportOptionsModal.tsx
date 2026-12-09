import React, { useState } from 'react';
import { FileText, Lock, X } from 'lucide-react';

interface PdfImportOptionsModalProps {
  fileName: string;
  mode: 'password' | 'page_range';
  errorMessage?: string | null;
  totalPages?: number;
  onCancel: () => void;
  onConfirm: (opts: { password?: string; pageRange?: string }) => void;
}

export const PdfImportOptionsModal: React.FC<PdfImportOptionsModalProps> = ({
  fileName,
  mode,
  errorMessage,
  totalPages = 0,
  onCancel,
  onConfirm,
}) => {
  const [password, setPassword] = useState('');
  const [pageRange, setPageRange] = useState(
    totalPages > 50 ? '1-50' : totalPages > 0 ? `1-${totalPages}` : '1-50'
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (mode === 'password') {
      if (!password) return;
      onConfirm({ password });
    } else {
      onConfirm({ pageRange: pageRange.trim() || '1-50' });
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={mode === 'password' ? 'Unlock Password-Protected PDF' : 'Select PDF Page Range'}
      data-testid="pdf-import-options-modal"
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md rounded-3xl border border-black/[0.08] dark:border-white/[0.08] bg-white dark:bg-[#171414] p-6 space-y-4 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            {mode === 'password' ? (
              <Lock className="w-5 h-5 text-[#C83E14] dark:text-[#F49342] shrink-0" />
            ) : (
              <FileText className="w-5 h-5 text-[#C83E14] dark:text-[#F49342] shrink-0" />
            )}
            <div className="min-w-0">
              <h2 className="font-display text-base font-semibold text-neutral-950 dark:text-white">
                {mode === 'password' ? 'Unlock Encrypted PDF' : 'Large PDF Detected'}
              </h2>
              <p className="text-xs text-neutral-500 dark:text-neutral-400 truncate">{fileName}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Cancel PDF import"
            className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-neutral-500 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {mode === 'password' ? (
          <div className="space-y-2">
            <p className="text-xs text-neutral-600 dark:text-neutral-400 leading-relaxed">
              This PDF is encrypted. Enter its password to unlock and rasterize pages locally in your browser.
            </p>
            <label htmlFor="pdf-unlock-password" className="block text-xs font-semibold text-neutral-700 dark:text-neutral-300">
              PDF Password
            </label>
            <input
              id="pdf-unlock-password"
              data-testid="pdf-unlock-password-input"
              type="password"
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter PDF password…"
              className="w-full h-10 px-3 rounded-xl border border-black/[0.12] dark:border-white/[0.14] bg-white dark:bg-[#221D1D] text-sm text-neutral-950 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#C83E14]"
            />
          </div>
        ) : (
          <div className="space-y-2.5">
            <p className="text-xs text-neutral-600 dark:text-neutral-400 leading-relaxed">
              This PDF contains <strong className="font-mono tabular-nums">{totalPages}</strong> pages. Choose a page range to import cleanly without exhausting browser memory.
            </p>
            <label htmlFor="pdf-import-range" className="block text-xs font-semibold text-neutral-700 dark:text-neutral-300">
              Pages to Import (e.g. 1-25, 30, 40-50)
            </label>
            <input
              id="pdf-import-range"
              data-testid="pdf-import-range-input"
              type="text"
              value={pageRange}
              onChange={(e) => setPageRange(e.target.value)}
              placeholder="1-50"
              className="w-full h-10 px-3 rounded-xl border border-black/[0.12] dark:border-white/[0.14] bg-white dark:bg-[#221D1D] font-mono text-sm text-neutral-950 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#C83E14]"
            />
            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { label: 'First 25', value: `1-${Math.min(25, totalPages)}` },
                { label: 'First 50', value: `1-${Math.min(50, totalPages)}` },
                { label: `All ${totalPages}`, value: `1-${totalPages}` },
              ].map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => setPageRange(preset.value)}
                  className="px-2.5 py-1 rounded-lg border border-black/[0.1] dark:border-white/[0.12] text-[11px] font-semibold text-neutral-700 dark:text-neutral-200 hover:border-[#C83E14] cursor-pointer"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {errorMessage && (
          <div className="p-2.5 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
            {errorMessage}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onCancel}
            className="min-h-[38px] px-4 py-1.5 rounded-full border border-black/[0.1] dark:border-white/[0.14] text-xs font-medium text-neutral-700 dark:text-neutral-300 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={mode === 'password' && !password}
            className="min-h-[38px] px-4 py-1.5 rounded-full bg-[#0B0B0D] dark:bg-[#E0531E] hover:bg-neutral-800 dark:hover:bg-[#C83E14] disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
          >
            {mode === 'password' ? 'Unlock & Import' : 'Import Selected Pages'}
          </button>
        </div>
      </form>
    </div>
  );
};
