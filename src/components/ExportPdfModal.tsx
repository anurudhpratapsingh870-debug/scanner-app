import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Download, FileCheck2, Lock, Loader2, X } from 'lucide-react';
import type {
  DocumentRecord,
  PdfExportOptions,
  PdfPageSize,
  PdfQualityPreset,
  UserSettings,
  WatermarkConfig,
} from '../types/document';
import {
  buildPdfFromDocument,
  estimatePdfExportPreview,
  isTallContinuousDocument,
  triggerFileDownload,
  type PdfLivePreviewEstimate,
} from '../pdf/pdfEngine';
import { checkEntitlement } from '../entitlements/entitlementManager';
import { formatBytes } from '../storage/documentDb';

interface ExportPdfModalProps {
  doc: DocumentRecord;
  settings: UserSettings;
  onClose: () => void;
  onExported: (byteLength: number) => void;
}

export const ExportPdfModal: React.FC<ExportPdfModalProps> = ({
  doc,
  settings,
  onClose,
  onExported,
}) => {
  const canSearchable = checkEntitlement(settings.subscriptionTier, 'searchable_pdf', settings.usage).allowed;
  const canHighQuality = checkEntitlement(settings.subscriptionTier, 'high_quality_pdf', settings.usage).allowed;
  const canWatermark = checkEntitlement(settings.subscriptionTier, 'custom_watermark', settings.usage).allowed;

  const isTallRoll = isTallContinuousDocument(doc);
  const [quality, setQuality] = useState<PdfQualityPreset>(canHighQuality ? 'high' : 'balanced');
  const [customQuality, setCustomQuality] = useState(0.82);
  const [targetMaxBytes, setTargetMaxBytes] = useState<number>(0);
  const [pageSize, setPageSize] = useState<PdfPageSize>(isTallRoll ? 'auto' : 'A4');
  const [searchableOcrLayer, setSearchableOcrLayer] = useState(canSearchable);
  const [includePageNumbers, setIncludePageNumbers] = useState(true);
  const [flattenAnnotations, setFlattenAnnotations] = useState(true);
  const [headerText, setHeaderText] = useState('');
  const [footerText, setFooterText] = useState('');
  const [watermarkEnabled, setWatermarkEnabled] = useState(Boolean(doc.watermark?.enabled && canWatermark));
  const [watermarkText, setWatermarkText] = useState(doc.watermark?.text || 'CONFIDENTIAL');
  const [watermarkOpacity, setWatermarkOpacity] = useState(doc.watermark?.opacity ?? 0.16);
  const [author, setAuthor] = useState(doc.metadata?.author || 'NOVA SCAN');

  const [exporting, setExporting] = useState(false);
  const [exportResult, setExportResult] = useState<{ bytes: number; filename: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Live compressed size & Page-1 legibility preview state (debounced + sequence-guarded)
  const [livePreview, setLivePreview] = useState<PdfLivePreviewEstimate | null>(null);
  const [previewBusy, setPreviewBusy] = useState(true);
  const previewSeqRef = useRef(0);
  const firstPreviewRunRef = useRef(true);

  useEffect(() => {
    const seq = ++previewSeqRef.current;
    setPreviewBusy(true);
    const delayMs = firstPreviewRunRef.current ? 0 : 180;
    firstPreviewRunRef.current = false;

    const timer = window.setTimeout(() => {
      const watermark: WatermarkConfig | undefined =
        watermarkEnabled && canWatermark
          ? {
              enabled: true,
              text: watermarkText,
              opacity: watermarkOpacity,
              rotation: 35,
              fontSize: 40,
              color: '#475569',
            }
          : undefined;

      const options: PdfExportOptions = {
        quality,
        customQuality,
        targetMaxBytes: targetMaxBytes > 0 ? targetMaxBytes : undefined,
        smartMonochrome: true,
        pageSize,
        searchableOcrLayer: searchableOcrLayer && canSearchable,
        includePageNumbers,
        headerText,
        footerText,
        watermark,
        flattenAnnotations,
        author,
        title: doc.title,
        subject: doc.docType,
      };

      void estimatePdfExportPreview(doc, options)
        .then((est) => {
          if (seq !== previewSeqRef.current) return;
          setLivePreview(est);
        })
        .catch(() => {
          // Non-fatal: keep previous preview if transient
        })
        .finally(() => {
          if (seq === previewSeqRef.current) {
            setPreviewBusy(false);
          }
        });
    }, delayMs);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    doc,
    quality,
    customQuality,
    targetMaxBytes,
    pageSize,
    searchableOcrLayer,
    canSearchable,
    includePageNumbers,
    flattenAnnotations,
    headerText,
    footerText,
    watermarkEnabled,
    canWatermark,
    watermarkText,
    watermarkOpacity,
    author,
  ]);

  const handleExport = async () => {
    setExporting(true);
    setError(null);
    try {
      const watermark: WatermarkConfig | undefined = watermarkEnabled
        ? {
            enabled: true,
            text: watermarkText,
            opacity: watermarkOpacity,
            rotation: 35,
            fontSize: 40,
            color: '#475569',
          }
        : undefined;

      const options: PdfExportOptions = {
        quality,
        customQuality,
        targetMaxBytes: targetMaxBytes > 0 ? targetMaxBytes : undefined,
        smartMonochrome: true,
        pageSize,
        searchableOcrLayer: searchableOcrLayer && canSearchable,
        includePageNumbers,
        headerText,
        footerText,
        watermark,
        flattenAnnotations,
        author,
        title: doc.title,
        subject: doc.docType,
      };

      const pdfBytes = await buildPdfFromDocument(doc, options);
      const filename = doc.title.toLowerCase().endsWith('.pdf') ? doc.title : `${doc.title}.pdf`;
      triggerFileDownload(pdfBytes, filename, 'application/pdf');
      setExportResult({ bytes: pdfBytes.byteLength, filename });
      onExported(pdfBytes.byteLength);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'PDF generation failed.');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Export PDF Settings"
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div className="w-full max-w-xl rounded-3xl border border-black/[0.08] dark:border-white/[0.08] bg-white dark:bg-[#171414] shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Export PDF</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {doc.title} · {doc.pages.length} {doc.pages.length === 1 ? 'page' : 'pages'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close export modal"
            className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-5">
          {/* Live Compressed Size & Page-1 Legibility Preview */}
          <div
            data-testid="export-live-preview"
            className="rounded-2xl border border-black/[0.06] dark:border-white/[0.08] bg-[#F7F7F9] dark:bg-white/[0.03] p-3.5 flex items-center gap-4"
          >
            <div className="w-[64px] h-[84px] rounded-xl border border-black/[0.08] dark:border-white/[0.1] bg-white dark:bg-black/40 overflow-hidden shrink-0 flex items-center justify-center">
              {livePreview?.pageOnePreviewDataUrl ? (
                <img
                  src={livePreview.pageOnePreviewDataUrl}
                  alt="Compressed page 1 preview"
                  className="w-full h-full object-cover object-top"
                />
              ) : (
                <Loader2 className="w-4 h-4 animate-spin text-neutral-400" />
              )}
            </div>

            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                  Live Output Estimate
                </span>
                {previewBusy ? (
                  <span className="inline-flex items-center gap-1 text-[11px] text-neutral-500 dark:text-neutral-400">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    Updating…
                  </span>
                ) : (
                  <span className="text-[11px] font-medium text-neutral-600 dark:text-neutral-300">
                    {livePreview?.pageOneFormat === 'png' ? '1-Bit Monochrome' : 'Optimized JPEG'}
                  </span>
                )}
              </div>

              <div className="flex items-baseline gap-2 flex-wrap">
                <span
                  data-testid="export-live-size-value"
                  className="font-display text-xl font-semibold font-mono tabular-nums text-neutral-950 dark:text-white"
                >
                  {livePreview ? formatBytes(livePreview.estimatedBytes) : '—'}
                </span>
                {livePreview && !livePreview.exact && (
                  <span className="text-[11px] text-neutral-500 dark:text-neutral-400">est.</span>
                )}
                {livePreview && livePreview.pageOneDimensions.width > 0 && (
                  <span className="text-[11px] font-mono tabular-nums text-neutral-500 dark:text-neutral-400">
                    · {livePreview.pageOneDimensions.width}×{livePreview.pageOneDimensions.height}px
                  </span>
                )}
              </div>

              <div className="text-[11px] text-neutral-600 dark:text-neutral-400 flex items-center gap-1.5 flex-wrap">
                {targetMaxBytes > 0 && livePreview ? (
                  <span
                    className={`inline-flex items-center gap-1 font-medium ${
                      livePreview.fitsTargetCap
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-amber-700 dark:text-amber-400'
                    }`}
                  >
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    {livePreview.fitsTargetCap
                      ? `Fits within ${formatBytes(targetMaxBytes)} limit`
                      : `Closest fit above ${formatBytes(targetMaxBytes)}`}
                  </span>
                ) : (
                  <span>
                    Page 1 compressed legibility preview · {doc.pages.length}{' '}
                    {doc.pages.length === 1 ? 'page' : 'pages'}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Compression Quality */}
          <div className="space-y-2">
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
              Compression & Resolution
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              {(
                [
                  { id: 'low', label: 'Low Size', locked: false },
                  { id: 'balanced', label: 'Balanced', locked: false },
                  { id: 'high', label: 'High', locked: !canHighQuality },
                  { id: 'original', label: 'Original', locked: !canHighQuality },
                  { id: 'custom', label: 'Custom', locked: !canHighQuality },
                ] as const
              ).map((q) => (
                <button
                  key={q.id}
                  type="button"
                  disabled={q.locked}
                  onClick={() => setQuality(q.id)}
                  className={`px-3 py-2 rounded-lg text-xs font-medium border transition-colors inline-flex items-center justify-center gap-1 whitespace-nowrap cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                    quality === q.id
                      ? 'border-[#C83E14] bg-[#C83E14]/10 dark:bg-[#E0531E]/20 text-[#9C250B] dark:text-[#F49342]'
                      : 'border-black/[0.08] dark:border-white/[0.1] text-neutral-700 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-white/[0.05]'
                  }`}
                >
                  {q.locked && <Lock className="w-3 h-3" />}
                  {q.label}
                </button>
              ))}
            </div>
            {quality === 'custom' && (
              <div className="flex items-center gap-3 pt-1">
                <span className="text-xs text-slate-500">JPEG Quality</span>
                <input
                  type="range"
                  min="0.3"
                  max="0.98"
                  step="0.02"
                  value={customQuality}
                  onChange={(e) => setCustomQuality(Number(e.target.value))}
                  className="flex-1 accent-[#C83E14]"
                />
                <span className="text-xs font-mono tabular-nums text-slate-700 dark:text-slate-300">
                  {Math.round(customQuality * 100)}%
                </span>
              </div>
            )}

            {/* Target File Size Cap for Email / Government Portals */}
            <div className="pt-2 space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-700 dark:text-slate-300">
                  Target File Size Limit (Smart Monochrome + Auto-Fit)
                </span>
                <span className="font-mono text-[11px] text-slate-500">
                  {targetMaxBytes === 0 ? 'No limit' : `≤ ${formatBytes(targetMaxBytes)}`}
                </span>
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {[
                  { bytes: 0, label: 'No Limit' },
                  { bytes: 500 * 1024, label: '< 500 KB' },
                  { bytes: 1024 * 1024, label: '< 1 MB' },
                  { bytes: 2 * 1024 * 1024, label: '< 2 MB' },
                ].map((cap) => (
                  <button
                    key={cap.bytes}
                    type="button"
                    data-testid={`pdf-target-cap-${cap.bytes}`}
                    onClick={() => setTargetMaxBytes(cap.bytes)}
                    className={`px-2 py-1.5 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                      targetMaxBytes === cap.bytes
                        ? 'border-[#C83E14] bg-[#C83E14]/10 text-[#9C250B] dark:text-[#F49342]'
                        : 'border-black/[0.08] dark:border-white/[0.1] text-neutral-600 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-white/[0.05]'
                    }`}
                  >
                    {cap.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Page Size */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="pdf-page-size" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Page Size
              </label>
              {isTallRoll && pageSize === 'auto' && (
                <span
                  data-testid="export-continuous-roll-notice"
                  className="text-[11px] font-medium text-[#C83E14] dark:text-[#F49342]"
                >
                  Continuous Roll auto-selected for tall receipt
                </span>
              )}
            </div>
            <select
              id="pdf-page-size"
              data-testid="pdf-page-size-select"
              value={pageSize}
              onChange={(e) => setPageSize(e.target.value as PdfPageSize)}
              className="w-full h-10 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm text-slate-900 dark:text-slate-100"
            >
              <option value="auto">Auto / Continuous Roll (Best for Long Receipts)</option>
              <option value="A4">A4 (210 × 297 mm)</option>
              <option value="A3">A3 (297 × 420 mm)</option>
              <option value="Letter">US Letter (8.5 × 11 in)</option>
              <option value="Legal">US Legal (8.5 × 14 in)</option>
            </select>
          </div>

          {/* Toggles */}
          <div className="space-y-2.5 border-t border-slate-100 dark:border-slate-800 pt-4">
            <label className="flex items-center justify-between gap-3 text-sm text-slate-800 dark:text-slate-200 cursor-pointer">
              <div>
                <div className="font-medium flex items-center gap-1.5">
                  Searchable OCR Text Layer
                  {!canSearchable && <Lock className="w-3.5 h-3.5 text-slate-400" />}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  Embeds invisible selectable OCR text aligned on each PDF page
                </div>
              </div>
              <input
                type="checkbox"
                checked={searchableOcrLayer && canSearchable}
                disabled={!canSearchable}
                onChange={(e) => setSearchableOcrLayer(e.target.checked)}
                className="w-4 h-4 accent-[#C83E14]"
              />
            </label>

            <label className="flex items-center justify-between gap-3 text-sm text-slate-800 dark:text-slate-200 cursor-pointer">
              <span>Include Page Numbers (Page 1 of N)</span>
              <input
                type="checkbox"
                checked={includePageNumbers}
                onChange={(e) => setIncludePageNumbers(e.target.checked)}
                className="w-4 h-4 accent-[#C83E14]"
              />
            </label>

            <label className="flex items-center justify-between gap-3 text-sm text-slate-800 dark:text-slate-200 cursor-pointer">
              <span>Flatten Annotations & Digital Signatures</span>
              <input
                type="checkbox"
                checked={flattenAnnotations}
                onChange={(e) => setFlattenAnnotations(e.target.checked)}
                className="w-4 h-4 accent-[#C83E14]"
              />
            </label>

            <label className="flex items-center justify-between gap-3 text-sm text-slate-800 dark:text-slate-200 cursor-pointer">
              <span className="flex items-center gap-1.5">
                Diagonal Watermark
                {!canWatermark && <Lock className="w-3.5 h-3.5 text-slate-400" />}
              </span>
              <input
                type="checkbox"
                checked={watermarkEnabled && canWatermark}
                disabled={!canWatermark}
                onChange={(e) => setWatermarkEnabled(e.target.checked)}
                className="w-4 h-4 accent-[#C83E14]"
              />
            </label>

            {watermarkEnabled && canWatermark && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <input
                  type="text"
                  value={watermarkText}
                  onChange={(e) => setWatermarkText(e.target.value)}
                  placeholder="Watermark text"
                  aria-label="Watermark text"
                  className="h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                />
                <div className="flex items-center gap-2">
                  <span className="text-xs text-slate-500">Opacity</span>
                  <input
                    type="range"
                    min="0.06"
                    max="0.45"
                    step="0.02"
                    value={watermarkOpacity}
                    onChange={(e) => setWatermarkOpacity(Number(e.target.value))}
                    className="flex-1 accent-[#C83E14]"
                  />
                  <span className="text-xs font-mono tabular-nums">{Math.round(watermarkOpacity * 100)}%</span>
                </div>
              </div>
            )}
          </div>

          {/* Header, Footer & Metadata */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 border-t border-slate-100 dark:border-slate-800 pt-4">
            <div>
              <label htmlFor="pdf-header" className="block text-xs text-slate-500 mb-1">Header</label>
              <input
                id="pdf-header"
                type="text"
                value={headerText}
                onChange={(e) => setHeaderText(e.target.value)}
                placeholder="Optional header"
                className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
              />
            </div>
            <div>
              <label htmlFor="pdf-footer" className="block text-xs text-slate-500 mb-1">Footer</label>
              <input
                id="pdf-footer"
                type="text"
                value={footerText}
                onChange={(e) => setFooterText(e.target.value)}
                placeholder="Optional footer"
                className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
              />
            </div>
            <div>
              <label htmlFor="pdf-author" className="block text-xs text-slate-500 mb-1">PDF Author</label>
              <input
                id="pdf-author"
                type="text"
                value={author}
                onChange={(e) => setAuthor(e.target.value)}
                className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
              />
            </div>
          </div>

          {error && (
            <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
              {error}
            </div>
          )}

          {exportResult && (
            <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
              <FileCheck2 className="w-4 h-4 shrink-0" />
              <span>
                Exported <strong>{exportResult.filename}</strong> ({formatBytes(exportResult.bytes)})
              </span>
            </div>
          )}
        </div>

        <div className="px-6 py-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] px-4 py-2 rounded-lg text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
          >
            Close
          </button>
          <button
            type="button"
            disabled={exporting}
            onClick={() => void handleExport()}
            className="min-h-[40px] inline-flex items-center gap-2 px-5 py-2 rounded-full bg-[#0B0B0D] dark:bg-[#E0531E] hover:bg-neutral-800 dark:hover:bg-[#C83E14] disabled:opacity-60 text-white text-sm font-semibold cursor-pointer"
          >
            <Download className="w-4 h-4" />
            {exporting ? 'Generating PDF…' : 'Download PDF'}
          </button>
        </div>
      </div>
    </div>
  );
};
