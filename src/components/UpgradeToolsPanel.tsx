import React, { useMemo, useState } from 'react';
import {
  BookOpen,
  CreditCard,
  Download,
  FileSpreadsheet,
  FileText,
  Receipt,
  Sparkles,
  Upload,
} from 'lucide-react';
import type { DocumentRecord } from '../types/document';
import { buildDocxFromDocument, buildXlsxFromDocument, buildXlsxFromRows } from '../export/officeExporter';
import { composeTwoSideIdSheet, splitBookSpreadImage } from '../vision/idAndBookLayout';
import { buildExpenseLedger, expenseLedgerToCsv } from '../finance/expenseTracker';
import { buildPdfFromDocument, mergePdfBytes, triggerFileDownload } from '../pdf/pdfEngine';
import { formatBytes, hydrateDocumentPages } from '../storage/documentDb';

interface UpgradeToolsPanelProps {
  activeTool: 'office' | 'idbook' | 'expenses';
  documents: DocumentRecord[];
  onImportImagesAsDoc: (files: FileList) => void;
  onStatus: (msg: string) => void;
  onError: (msg: string) => void;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.readAsDataURL(file);
  });
}

function formatCurrency(amount: number, currency = 'USD'): string {
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: currency || 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${currency || 'USD'} ${amount.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  }
}

export const UpgradeToolsPanel: React.FC<UpgradeToolsPanelProps> = ({
  activeTool,
  documents,
  onStatus,
  onError,
}) => {
  const activeDocs = useMemo(() => documents.filter((d) => !d.trashed), [documents]);

  // Word & Excel Export State
  const [officeDocId, setOfficeDocId] = useState<string>(activeDocs[0]?.id ?? '');
  const selectedOfficeDoc = activeDocs.find((d) => d.id === officeDocId) ?? activeDocs[0];

  // ID Two-Side & Book Split State
  const [idFrontUrl, setIdFrontUrl] = useState<string>(
    activeDocs[0]?.pages[0]?.processedDataUrl || activeDocs[0]?.thumbnailDataUrl || ''
  );
  const [idBackUrl, setIdBackUrl] = useState<string>(
    activeDocs[1]?.pages[0]?.processedDataUrl ||
      activeDocs[1]?.thumbnailDataUrl ||
      activeDocs[0]?.pages[1]?.processedDataUrl ||
      ''
  );
  const [idResultUrl, setIdResultUrl] = useState<string>('');
  const [bookSpreadUrl, setBookSpreadUrl] = useState<string>(
    activeDocs[0]?.pages[0]?.processedDataUrl || activeDocs[0]?.thumbnailDataUrl || ''
  );
  const [bookSplitRatio, setBookSplitRatio] = useState<number>(0.5);
  const [bookSplitResult, setBookSplitResult] = useState<{ left: string; right: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // Expense Tracker Ledger (defaults to Receipts & Invoices so contracts don't skew tax reports)
  const [receiptsOnly, setReceiptsOnly] = useState<boolean>(true);
  const expenseSourceDocs = useMemo(
    () =>
      receiptsOnly
        ? activeDocs.filter((d) => d.docType === 'Receipt' || d.docType === 'Invoice')
        : activeDocs,
    [activeDocs, receiptsOnly]
  );
  const expenseReport = useMemo(() => buildExpenseLedger(expenseSourceDocs), [expenseSourceDocs]);
  const [selectedMonth, setSelectedMonth] = useState<string>('ALL');
  const filteredEntries = useMemo(
    () =>
      selectedMonth === 'ALL'
        ? expenseReport.entries
        : expenseReport.entries.filter((e) => e.monthKey === selectedMonth),
    [expenseReport.entries, selectedMonth]
  );

  const handleExportDocx = () => {
    if (!selectedOfficeDoc) {
      onError('Select a document to export to Word (.docx).');
      return;
    }
    const bytes = buildDocxFromDocument(selectedOfficeDoc);
    const filename = `${selectedOfficeDoc.title.replace(/\.pdf$/i, '')}.docx`;
    triggerFileDownload(
      bytes,
      filename,
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    );
    onStatus(`Exported ${filename} (${formatBytes(bytes.byteLength)})`);
  };

  const handleExportXlsx = () => {
    if (!selectedOfficeDoc) {
      onError('Select a document to export to Excel (.xlsx).');
      return;
    }
    const bytes = buildXlsxFromDocument(selectedOfficeDoc);
    const filename = `${selectedOfficeDoc.title.replace(/\.pdf$/i, '')}.xlsx`;
    triggerFileDownload(
      bytes,
      filename,
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    onStatus(`Exported ${filename} (${formatBytes(bytes.byteLength)})`);
  };

  const handleComposeIdCard = async () => {
    if (!idFrontUrl || !idBackUrl) {
      onError('Choose or upload both Front and Back ID card images.');
      return;
    }
    setBusy(true);
    try {
      const sheet = await composeTwoSideIdSheet(idFrontUrl, idBackUrl, {
        showLabels: true,
        showCutMarks: true,
      });
      setIdResultUrl(sheet.dataUrl);
      onStatus(`Composed two-side A4 ID layout (${sheet.width}×${sheet.height}px)`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'ID layout failed');
    } finally {
      setBusy(false);
    }
  };

  const handleSplitBook = async () => {
    if (!bookSpreadUrl) {
      onError('Choose or upload a 2-page book spread image.');
      return;
    }
    setBusy(true);
    try {
      const res = await splitBookSpreadImage(bookSpreadUrl, bookSplitRatio, 0.015);
      setBookSplitResult({ left: res.left.dataUrl, right: res.right.dataUrl });
      onStatus(`Split book spread into Left (${res.left.width}×${res.left.height}) & Right (${res.right.width}×${res.right.height}) pages`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Book split failed');
    } finally {
      setBusy(false);
    }
  };

  const handleExportExpenseCsv = () => {
    const csv = expenseLedgerToCsv(expenseReport);
    triggerFileDownload(csv, `NovaScan_Expense_Report_${new Date().toISOString().slice(0, 10)}.csv`, 'text/csv');
    onStatus(`Exported ${expenseReport.entries.length} receipt entries to CSV`);
  };

  const handleExportExpenseXlsx = () => {
    const headers = ['Date', 'Month', 'Merchant', 'Category', 'Document', 'Currency', 'Subtotal', 'Tax', 'Total'];
    const rows = expenseReport.entries.map((e) => [
      e.date,
      e.monthKey,
      e.merchant,
      e.category,
      e.documentTitle,
      e.currency,
      e.subtotal.toFixed(2),
      e.tax.toFixed(2),
      e.total.toFixed(2),
    ]);
    const bytes = buildXlsxFromRows('Expense Ledger', headers, rows);
    triggerFileDownload(
      bytes,
      `NovaScan_Expense_Ledger_${new Date().toISOString().slice(0, 10)}.xlsx`,
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    onStatus(`Exported Excel tax ledger (${formatBytes(bytes.byteLength)})`);
  };

  const handleExportBundledReceiptsPdf = async () => {
    const receiptDocs = activeDocs.filter((d) =>
      expenseReport.entries.some((e) => e.documentId === d.id)
    );
    if (receiptDocs.length === 0) {
      onError('No receipts or invoices found to bundle.');
      return;
    }
    setBusy(true);
    try {
      const pdfs: Uint8Array[] = [];
      for (const rawDoc of receiptDocs) {
        const d = await hydrateDocumentPages(rawDoc);
        pdfs.push(
          await buildPdfFromDocument(d, {
            quality: 'balanced',
            pageSize: 'A4',
            searchableOcrLayer: true,
            includePageNumbers: true,
            flattenAnnotations: true,
            headerText: `NOVA SCAN Expense Bundle · ${expenseReport.currency} ${expenseReport.totalSpend.toFixed(2)} Total`,
          })
        );
      }
      const merged = pdfs.length > 1 ? await mergePdfBytes(pdfs) : pdfs[0];
      triggerFileDownload(merged, `NovaScan_Receipts_Bundle_${new Date().toISOString().slice(0, 10)}.pdf`);
      onStatus(`Exported bundled receipt PDF (${receiptDocs.length} files, ${formatBytes(merged.byteLength)})`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Receipt PDF bundle failed');
    } finally {
      setBusy(false);
    }
  };

  if (activeTool === 'office') {
    return (
      <div className="space-y-5">
        <div>
          <h2 className="font-display text-lg font-semibold text-[#111114] dark:text-white">
            Convert Scans to Word (.docx) &amp; Excel (.xlsx)
          </h2>
          <p className="text-sm text-zinc-500 dark:text-zinc-400">
            Generate real Microsoft Word documents preserving headings, OCR paragraphs, and tables, or spreadsheet-ready Excel workbooks — 100% locally offline.
          </p>
        </div>

        <div className="space-y-2">
          <label htmlFor="office-doc-select" className="block text-xs font-medium text-zinc-600 dark:text-zinc-300">
            Source Document
          </label>
          <select
            id="office-doc-select"
            value={selectedOfficeDoc?.id ?? ''}
            onChange={(e) => setOfficeDocId(e.target.value)}
            className="w-full h-10 px-3 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#231F1F] text-sm"
          >
            {activeDocs.map((d) => (
              <option key={d.id} value={d.id}>
                {d.title} ({d.pages.length}p · {d.intelligence.tables.length} tables)
              </option>
            ))}
          </select>
        </div>

        {selectedOfficeDoc && (
          <div className="p-4 rounded-2xl bg-[#F4F4F6] dark:bg-[#1F1B1B] text-xs text-zinc-600 dark:text-zinc-300 space-y-1">
            <div className="font-semibold text-[#111114] dark:text-white">{selectedOfficeDoc.title}</div>
            <div>
              {selectedOfficeDoc.pages.length} page(s) · {selectedOfficeDoc.docType} ·{' '}
              {selectedOfficeDoc.intelligence.tables.length} structured table(s) detected
            </div>
          </div>
        )}

        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            onClick={handleExportDocx}
            className="min-h-[44px] px-5 py-2.5 rounded-full bg-[#0B0B0D] dark:bg-[#E0531E] hover:bg-neutral-800 dark:hover:bg-[#C83E14] text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer"
          >
            <FileText className="w-4 h-4" />
            Export Word (.docx)
          </button>
          <button
            type="button"
            onClick={handleExportXlsx}
            className="min-h-[44px] px-5 py-2.5 rounded-full bg-[#C83E14] hover:bg-[#A7310D] text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer"
          >
            <FileSpreadsheet className="w-4 h-4" />
            Export Excel (.xlsx)
          </button>
        </div>
      </div>
    );
  }

  if (activeTool === 'idbook') {
    return (
      <div className="space-y-8">
        {/* Section 1: Two-Side ID Card A4 Layout */}
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <CreditCard className="w-5 h-5 text-[#C83E14] dark:text-[#F28C38]" />
            <div>
              <h2 className="font-display text-lg font-semibold text-[#111114] dark:text-white">
                ID Card Two-Side Printable A4 Layout
              </h2>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Place Front and Back of an ID, driver&apos;s license, or business card centered on one printable A4 page with cut guides.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="p-3.5 rounded-2xl border border-black/[0.06] dark:border-white/[0.08] space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#111114] dark:text-white">Front Side</span>
                <label className="text-xs font-medium text-[#C83E14] dark:text-[#F28C38] hover:underline cursor-pointer inline-flex items-center gap-1">
                  <Upload className="w-3.5 h-3.5" />
                  Upload
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (f) setIdFrontUrl(await readFileAsDataUrl(f));
                    }}
                  />
                </label>
              </div>
              {idFrontUrl && (
                <img src={idFrontUrl} alt="ID front preview" className="w-full h-32 object-cover rounded-xl bg-zinc-100" />
              )}
            </div>

            <div className="p-3.5 rounded-2xl border border-black/[0.06] dark:border-white/[0.08] space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#111114] dark:text-white">Back Side</span>
                <label className="text-xs font-medium text-[#C83E14] dark:text-[#F28C38] hover:underline cursor-pointer inline-flex items-center gap-1">
                  <Upload className="w-3.5 h-3.5" />
                  Upload
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (f) setIdBackUrl(await readFileAsDataUrl(f));
                    }}
                  />
                </label>
              </div>
              {idBackUrl && (
                <img src={idBackUrl} alt="ID back preview" className="w-full h-32 object-cover rounded-xl bg-zinc-100" />
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleComposeIdCard()}
              className="min-h-[42px] px-5 py-2 rounded-full bg-[#0B0B0D] dark:bg-[#E0531E] text-white text-xs font-semibold inline-flex items-center gap-2 cursor-pointer"
            >
              <Sparkles className="w-4 h-4" />
              Compose Two-Side A4 Sheet
            </button>
            {idResultUrl && (
              <button
                type="button"
                onClick={() => {
                  const link = document.createElement('a');
                  link.href = idResultUrl;
                  link.download = 'ID_Card_TwoSide_A4.jpg';
                  link.click();
                }}
                className="min-h-[42px] px-4 py-2 rounded-full border border-zinc-200 dark:border-zinc-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Download A4 JPG
              </button>
            )}
          </div>

          {idResultUrl && (
            <div className="max-w-xs rounded-2xl overflow-hidden border border-black/[0.08] shadow-sm bg-white">
              <img src={idResultUrl} alt="Composed two-side ID A4 sheet" className="w-full h-auto" />
            </div>
          )}
        </div>

        <hr className="border-black/[0.06] dark:border-white/[0.08]" />

        {/* Section 2: Book Spread Splitter */}
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <BookOpen className="w-5 h-5 text-[#C83E14] dark:text-[#F28C38]" />
            <div>
              <h2 className="font-display text-lg font-semibold text-[#111114] dark:text-white">
                Book Spread Auto-Splitter
              </h2>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Split a 2-page open book photo cleanly along the spine into two separate sequential pages.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4">
            <label className="min-h-[38px] px-3.5 py-2 rounded-full border border-zinc-200 dark:border-zinc-700 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              Upload Book Spread
              <input
                type="file"
                accept="image/*"
                className="hidden"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (f) setBookSpreadUrl(await readFileAsDataUrl(f));
                }}
              />
            </label>
            <label className="inline-flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-300">
              <span>Spine Position ({Math.round(bookSplitRatio * 100)}%)</span>
              <input
                type="range"
                min="0.35"
                max="0.65"
                step="0.01"
                value={bookSplitRatio}
                onChange={(e) => setBookSplitRatio(Number(e.target.value))}
                className="w-28 accent-[#C83E14]"
              />
            </label>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSplitBook()}
              className="min-h-[40px] px-5 py-2 rounded-full bg-[#C83E14] hover:bg-[#A7310D] text-white text-xs font-semibold cursor-pointer"
            >
              Split into 2 Pages
            </button>
          </div>

          {bookSplitResult && (
            <div className="grid grid-cols-2 gap-4 max-w-lg">
              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-zinc-600 dark:text-zinc-300">Left Page</div>
                <img src={bookSplitResult.left} alt="Book split left page" className="w-full rounded-xl border border-black/[0.08]" />
              </div>
              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-zinc-600 dark:text-zinc-300">Right Page</div>
                <img src={bookSplitResult.right} alt="Book split right page" className="w-full rounded-xl border border-black/[0.08]" />
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  // Receipt Expense Tracker & Tax Ledger
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="font-display text-lg font-semibold text-[#111114] dark:text-white flex items-center gap-2">
            <Receipt className="w-5 h-5 text-[#C83E14] dark:text-[#F28C38]" />
            Receipt Expense Tracker &amp; Tax Reports
          </h2>
          <p className="text-sm text-zinc-500 dark:text-zinc-400">
            Automatically tallies scanned receipts &amp; invoices by category and month for accountant-ready exports.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={handleExportExpenseCsv}
            className="min-h-[38px] px-3.5 py-2 rounded-full border border-zinc-200 dark:border-zinc-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={handleExportExpenseXlsx}
            className="min-h-[38px] px-3.5 py-2 rounded-full bg-[#C83E14] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            Export Excel (.xlsx)
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleExportBundledReceiptsPdf()}
            className="min-h-[38px] px-3.5 py-2 rounded-full bg-[#0B0B0D] dark:bg-white dark:text-[#0B0B0D] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <FileText className="w-3.5 h-3.5" />
            Bundled Receipts PDF
          </button>
        </div>
      </div>

      {/* KPI Summary Row */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="p-4 rounded-2xl bg-[#F4F4F6] dark:bg-[#1F1B1B]">
          <div className="text-xs text-zinc-500 dark:text-zinc-400">Total Tracked Spend</div>
          <div
            data-testid="expense-total-spend"
            className="mt-1 font-display text-2xl font-semibold tabular-nums text-[#111114] dark:text-white"
          >
            {formatCurrency(expenseReport.totalSpend, expenseReport.currency)}
          </div>
        </div>
        <div className="p-4 rounded-2xl bg-[#F4F4F6] dark:bg-[#1F1B1B]">
          <div className="text-xs text-zinc-500 dark:text-zinc-400">Deductible Tax Captured</div>
          <div className="mt-1 font-display text-2xl font-semibold tabular-nums text-[#C83E14] dark:text-[#F28C38]">
            {formatCurrency(expenseReport.totalTax, expenseReport.currency)}
          </div>
        </div>
        <div className="p-4 rounded-2xl bg-[#F4F4F6] dark:bg-[#1F1B1B]">
          <div className="text-xs text-zinc-500 dark:text-zinc-400">
            {receiptsOnly ? 'Receipts & Invoices' : 'Documents Tracked'}
          </div>
          <div className="mt-1 font-display text-2xl font-semibold tabular-nums text-[#111114] dark:text-white">
            {expenseReport.entries.length}
          </div>
        </div>
      </div>

      {/* Category Breakdown */}
      {expenseReport.byCategory.length > 0 && (
        <div className="space-y-2.5">
          <div className="text-xs font-semibold text-zinc-500 dark:text-zinc-400 uppercase tracking-wider">
            Category Breakdown
          </div>
          <div className="space-y-2">
            {expenseReport.byCategory.map((cat) => (
              <div key={cat.category} className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-[#111114] dark:text-white">
                    {cat.category} ({cat.count})
                  </span>
                  <span className="font-mono tabular-nums text-zinc-600 dark:text-zinc-300">
                    {formatCurrency(cat.total, expenseReport.currency)} · {cat.sharePercent}%
                  </span>
                </div>
                <div className="h-2 rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-[#861108] via-[#D4471A] to-[#F2913D]"
                    style={{ width: `${Math.max(4, cat.sharePercent)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Scope + Month Filter + Ledger Table */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="text-xs font-semibold text-zinc-500 dark:text-zinc-400 uppercase tracking-wider">
              Itemized Tax Ledger
            </div>
            <div
              data-testid="expense-scope-toggle"
              className="inline-flex rounded-full bg-[#F4F4F6] dark:bg-[#231F1F] p-0.5 border border-black/[0.05] dark:border-white/[0.06]"
            >
              <button
                type="button"
                onClick={() => {
                  setReceiptsOnly(true);
                  setSelectedMonth('ALL');
                }}
                className={`px-2.5 py-1 rounded-full text-[11px] font-semibold transition-colors cursor-pointer ${
                  receiptsOnly
                    ? 'bg-[#0B0B0D] dark:bg-[#E0531E] text-white'
                    : 'text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white'
                }`}
              >
                Receipts &amp; Invoices
              </button>
              <button
                type="button"
                onClick={() => {
                  setReceiptsOnly(false);
                  setSelectedMonth('ALL');
                }}
                className={`px-2.5 py-1 rounded-full text-[11px] font-semibold transition-colors cursor-pointer ${
                  !receiptsOnly
                    ? 'bg-[#0B0B0D] dark:bg-[#E0531E] text-white'
                    : 'text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white'
                }`}
              >
                All Docs
              </button>
            </div>
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto">
            <button
              type="button"
              onClick={() => setSelectedMonth('ALL')}
              className={`px-3 py-1 rounded-full text-xs font-medium cursor-pointer ${
                selectedMonth === 'ALL'
                  ? 'bg-[#0B0B0D] dark:bg-[#E0531E] text-white'
                  : 'bg-[#F4F4F6] dark:bg-[#231F1F] text-zinc-600 dark:text-zinc-300'
              }`}
            >
              All Months
            </button>
            {expenseReport.byMonth.map((m) => (
              <button
                key={m.monthKey}
                type="button"
                onClick={() => setSelectedMonth(m.monthKey)}
                className={`px-3 py-1 rounded-full text-xs font-mono cursor-pointer ${
                  selectedMonth === m.monthKey
                    ? 'bg-[#0B0B0D] dark:bg-[#E0531E] text-white'
                    : 'bg-[#F4F4F6] dark:bg-[#231F1F] text-zinc-600 dark:text-zinc-300'
                }`}
              >
                {m.monthKey}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto rounded-2xl border border-black/[0.06] dark:border-white/[0.08]">
          <table className="w-full text-xs text-left">
            <thead className="bg-[#F4F4F6] dark:bg-[#1F1B1B]">
              <tr>
                <th className="px-3.5 py-2.5 font-semibold">Date</th>
                <th className="px-3.5 py-2.5 font-semibold">Merchant</th>
                <th className="px-3.5 py-2.5 font-semibold">Category</th>
                <th className="px-3.5 py-2.5 font-semibold text-right">Tax</th>
                <th className="px-3.5 py-2.5 font-semibold text-right">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black/[0.05] dark:divide-white/[0.06]">
              {filteredEntries.map((entry) => (
                <tr key={entry.documentId}>
                  <td className="px-3.5 py-2.5 font-mono tabular-nums text-zinc-500">{entry.date}</td>
                  <td className="px-3.5 py-2.5 font-medium text-[#111114] dark:text-white">{entry.merchant}</td>
                  <td className="px-3.5 py-2.5 text-zinc-600 dark:text-zinc-300">{entry.category}</td>
                  <td className="px-3.5 py-2.5 font-mono tabular-nums text-right text-zinc-500">
                    {formatCurrency(entry.tax, entry.currency)}
                  </td>
                  <td className="px-3.5 py-2.5 font-mono tabular-nums font-semibold text-right text-[#111114] dark:text-white">
                    {formatCurrency(entry.total, entry.currency)}
                  </td>
                </tr>
              ))}
              {filteredEntries.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-zinc-500">
                    Scan any receipt or invoice to automatically populate your monthly expense tracker.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
