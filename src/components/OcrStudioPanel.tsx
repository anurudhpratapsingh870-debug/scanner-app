import React, { useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FileCode2,
  FileSpreadsheet,
  FileText,
  ListChecks,
  Replace,
  ScanText,
  Search,
  Sparkles,
  Table2,
  Volume2,
  VolumeX,
  Wand2,
  WifiOff,
} from 'lucide-react';
import type {
  DocumentRecord,
  OcrBlockCategory,
  OcrLayoutBlock,
  ScanPage,
} from '../types/document';
import {
  cleanOcrTranscript,
  computeOcrQualityMetrics,
  extractStructuredOcrBlocks,
  formatOcrAsMarkdown,
  searchInPages,
  suggestSmartFilename,
  tableToCsv,
} from '../ocr/localIntelligence';
import { triggerFileDownload } from '../pdf/pdfEngine';
import { buildXlsxFromDocument } from '../export/officeExporter';

interface OcrStudioPanelProps {
  doc: DocumentRecord;
  activePage: ScanPage;
  activeIndex: number;
  ocrLoading: boolean;
  offlineOcrLoading?: boolean;
  offlineOcrProgress?: string | null;
  ocrError: string | null;
  liveTextOverlayEnabled: boolean;
  selectedBlockId: string | null;
  onToggleLiveTextOverlay: () => void;
  onSelectBlock: (blockId: string | null) => void;
  onRunOfflineOcr?: () => void;
  onRunCloudOcr: () => void;
  onOcrTextChange: (newText: string) => void;
  onSelectPageIndex: (idx: number) => void;
  onApplySuggestedFilename: (suggested: string) => void;
  onShowToast: (msg: string) => void;
}

type OcrSubView = 'blocks' | 'fields' | 'tables' | 'transcript';

const CATEGORY_LABELS: Record<OcrBlockCategory, string> = {
  heading: 'HEADING',
  key_value: 'KEY · VALUE',
  amount: 'AMOUNT',
  table: 'TABLE ROW',
  contact: 'CONTACT',
  paragraph: 'TEXT',
};

export const OcrStudioPanel: React.FC<OcrStudioPanelProps> = ({
  doc,
  activePage,
  ocrLoading,
  offlineOcrLoading = false,
  offlineOcrProgress = null,
  ocrError,
  liveTextOverlayEnabled,
  selectedBlockId,
  onToggleLiveTextOverlay,
  onSelectBlock,
  onRunOfflineOcr,
  onRunCloudOcr,
  onOcrTextChange,
  onSelectPageIndex,
  onApplySuggestedFilename,
  onShowToast,
}) => {
  const [subView, setSubView] = useState<OcrSubView>('blocks');
  const [searchQuery, setSearchQuery] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [showMarkdownPreview, setShowMarkdownPreview] = useState(false);
  const [showFindReplace, setShowFindReplace] = useState(false);
  const [findTerm, setFindTerm] = useState('');
  const [replaceTerm, setReplaceTerm] = useState('');
  const [isSpeaking, setIsSpeaking] = useState(false);

  const blocks = useMemo<OcrLayoutBlock[]>(
    () => extractStructuredOcrBlocks(activePage.ocrText),
    [activePage.ocrText]
  );

  const metrics = useMemo(
    () => computeOcrQualityMetrics(activePage.ocrText, blocks),
    [activePage.ocrText, blocks]
  );

  const searchMatches = useMemo(
    () => searchInPages(doc.pages, searchQuery),
    [doc.pages, searchQuery]
  );

  const smartSuggestion = useMemo(
    () =>
      doc.intelligence.suggestedFilename ||
      suggestSmartFilename(doc.pages.map((p) => p.ocrText).join('\n'), doc.docType),
    [doc.docType, doc.intelligence.suggestedFilename, doc.pages]
  );

  const markdownOutput = useMemo(
    () =>
      formatOcrAsMarkdown(
        doc.title,
        activePage.ocrText,
        doc.intelligence.tables,
        doc.intelligence.receipt
      ),
    [activePage.ocrText, doc.intelligence.receipt, doc.intelligence.tables, doc.title]
  );

  const structuredFieldRows = useMemo(() => {
    const rows: { id: string; group: string; label: string; value: string }[] = [];
    const seen = new Set<string>();

    const addRow = (group: string, label: string, value: string) => {
      const cleanVal = value.trim();
      if (!cleanVal) return;
      const dedupeKey = `${label.toLowerCase()}::${cleanVal.toLowerCase()}`;
      if (seen.has(dedupeKey)) return;
      seen.add(dedupeKey);
      rows.push({
        id: `fld-${rows.length + 1}`,
        group,
        label,
        value: cleanVal,
      });
    };

    if (doc.intelligence.receipt) {
      const r = doc.intelligence.receipt;
      addRow('Receipt', 'Merchant', r.merchant);
      addRow('Receipt', 'Date', r.date);
      if (r.subtotal) addRow('Receipt', 'Subtotal', r.subtotal);
      if (r.tax) addRow('Receipt', 'Tax', r.tax);
      addRow('Receipt', 'Total', r.total);
    }

    for (const blk of blocks) {
      if (blk.key && blk.value) {
        addRow('Key-Value', blk.key, blk.value);
      }
    }

    doc.intelligence.entities.amounts.forEach((v, i) =>
      addRow('Entity', `Currency Amount #${i + 1}`, v)
    );
    doc.intelligence.entities.dates.forEach((v, i) =>
      addRow('Entity', `Detected Date #${i + 1}`, v)
    );
    doc.intelligence.entities.emails.forEach((v) => addRow('Contact', 'Email Address', v));
    doc.intelligence.entities.phones.forEach((v) => addRow('Contact', 'Phone Number', v));
    doc.intelligence.entities.urls.forEach((v) => addRow('Contact', 'Web URL', v));

    return rows;
  }, [blocks, doc.intelligence.entities, doc.intelligence.receipt]);

  const copyValue = async (key: string, value: string, label?: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      if (label) onShowToast(`Copied ${label}`);
      window.setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 1600);
    } catch {
      onShowToast('Clipboard write unavailable in this browser context');
    }
  };

  const toggleReadAloud = () => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      onShowToast('Speech synthesis is not available in this browser');
      return;
    }
    if (isSpeaking) {
      window.speechSynthesis.cancel();
      setIsSpeaking(false);
      return;
    }
    const textToRead = activePage.ocrText.trim();
    if (!textToRead) {
      onShowToast('No OCR text on this page to read aloud');
      return;
    }
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(textToRead);
    utterance.rate = 1.02;
    utterance.onend = () => setIsSpeaking(false);
    utterance.onerror = () => setIsSpeaking(false);
    setIsSpeaking(true);
    window.speechSynthesis.speak(utterance);
  };

  const handleReplaceAll = () => {
    if (!findTerm) return;
    const next = activePage.ocrText.split(findTerm).join(replaceTerm);
    onOcrTextChange(next);
    onShowToast(`Replaced occurrences of "${findTerm}"`);
  };

  const filteredBlocks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return blocks;
    return blocks.filter((b) => b.text.toLowerCase().includes(q));
  }, [blocks, searchQuery]);

  return (
    <div className="flex flex-col h-full min-h-0 bg-white dark:bg-[#141111]">
      {/* OCR Studio Command Header */}
      <div className="p-3.5 border-b border-black/[0.06] dark:border-white/[0.08] space-y-3 shrink-0">
        {/* Top Metrics & Live Text Switch */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-neutral-600 dark:text-neutral-300">
            <span className="font-mono font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
              {doc.intelligence.ocrConfidence ?? metrics.overallConfidence}% OCR
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-medium text-neutral-900 dark:text-neutral-100">
              {metrics.readabilityGrade}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{metrics.wordCount} words</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{metrics.blockCount} blocks</span>
          </div>

          <button
            type="button"
            onClick={onToggleLiveTextOverlay}
            aria-pressed={liveTextOverlayEnabled}
            className={`min-h-[28px] px-2.5 py-1 rounded-md text-[11px] font-semibold inline-flex items-center gap-1.5 border transition-colors cursor-pointer ${
              liveTextOverlayEnabled
                ? 'border-[#C83E14] bg-[#C83E14]/10 text-[#C83E14] dark:text-[#F49342]'
                : 'border-black/[0.08] dark:border-white/[0.12] text-neutral-600 dark:text-neutral-300 hover:bg-black/[0.04]'
            }`}
          >
            <ScanText className="w-3.5 h-3.5" />
            {liveTextOverlayEnabled ? 'Live Text Overlay: ON' : 'Live Text Overlay: OFF'}
          </button>
        </div>

        {/* Primary OCR Actions Row */}
        <div className="flex flex-wrap items-center gap-1.5">
          {onRunOfflineOcr && (
            <button
              type="button"
              data-testid="run-offline-ocr-btn"
              disabled={ocrLoading || offlineOcrLoading}
              onClick={onRunOfflineOcr}
              title="Run 100% on-device Tesseract OCR completely offline without Cloud AI"
              className="flex-1 min-h-[36px] inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-black/[0.12] dark:border-white/[0.16] bg-white dark:bg-[#1F1A1A] hover:border-[#C83E14] disabled:opacity-60 text-neutral-900 dark:text-neutral-100 text-xs font-semibold whitespace-nowrap cursor-pointer"
            >
              <WifiOff className="w-3.5 h-3.5 text-[#C83E14] dark:text-[#F49342]" />
              {offlineOcrLoading ? offlineOcrProgress || 'Offline OCR…' : 'Offline OCR'}
            </button>
          )}

          <button
            type="button"
            disabled={ocrLoading || offlineOcrLoading}
            onClick={onRunCloudOcr}
            className="flex-1 min-h-[36px] inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0B0B0D] dark:bg-[#E0531E] hover:bg-neutral-800 dark:hover:bg-[#C83E14] disabled:opacity-60 text-white text-xs font-semibold whitespace-nowrap cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {ocrLoading ? 'Running Vision OCR…' : 'AI OCR & Classify'}
          </button>

          <button
            type="button"
            onClick={() => void copyValue('full-ocr', activePage.ocrText, 'page OCR text')}
            className="min-h-[36px] px-2.5 py-1.5 rounded-lg border border-black/[0.08] dark:border-white/[0.12] text-xs font-medium text-neutral-800 dark:text-neutral-200 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] inline-flex items-center gap-1 cursor-pointer"
          >
            {copiedKey === 'full-ocr' ? (
              <Check className="w-3.5 h-3.5 text-emerald-600" />
            ) : (
              <Copy className="w-3.5 h-3.5" />
            )}
            {copiedKey === 'full-ocr' ? 'Copied' : 'Copy text'}
          </button>

          <button
            type="button"
            onClick={() => {
              const allText = doc.pages
                .map((p) => `--- Page ${p.pageNumber} ---\n${p.ocrText}`)
                .join('\n\n');
              triggerFileDownload(
                allText,
                `${doc.title.replace(/\.pdf$/i, '')}.txt`,
                'text/plain'
              );
              onShowToast('Exported plain text (.txt)');
            }}
            className="min-h-[36px] px-2.5 py-1.5 rounded-lg border border-black/[0.08] dark:border-white/[0.12] text-xs font-medium text-neutral-800 dark:text-neutral-200 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] cursor-pointer"
          >
            Export TXT
          </button>

          <button
            type="button"
            onClick={toggleReadAloud}
            title={isSpeaking ? 'Stop reading aloud' : 'Read OCR transcript aloud'}
            aria-label={isSpeaking ? 'Stop reading aloud' : 'Read OCR transcript aloud'}
            className={`min-w-[36px] min-h-[36px] px-2 rounded-lg border inline-flex items-center justify-center cursor-pointer ${
              isSpeaking
                ? 'border-[#C83E14] bg-[#C83E14]/10 text-[#C83E14]'
                : 'border-black/[0.08] dark:border-white/[0.12] text-neutral-600 dark:text-neutral-300 hover:bg-black/[0.04]'
            }`}
          >
            {isSpeaking ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
          </button>
        </div>

        {ocrError && (
          <div className="p-2.5 rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
            {ocrError}
          </div>
        )}

        {/* Smart Filename Suggestion */}
        {smartSuggestion && smartSuggestion !== doc.title && (
          <div className="px-3 py-2 rounded-lg bg-neutral-50 dark:bg-white/[0.04] border border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[11px] text-neutral-500 dark:text-neutral-400">
                Smart OCR Filename
              </div>
              <div className="text-xs font-mono font-medium text-neutral-900 dark:text-neutral-100 truncate">
                {smartSuggestion}
              </div>
            </div>
            <button
              type="button"
              onClick={() => onApplySuggestedFilename(smartSuggestion)}
              className="px-2.5 py-1 rounded-md bg-white dark:bg-neutral-900 border border-black/[0.08] dark:border-white/[0.12] text-xs font-semibold text-[#C83E14] dark:text-[#F49342] shrink-0 cursor-pointer"
            >
              Apply
            </button>
          </div>
        )}

        {/* Search inside OCR across pages */}
        <div className="space-y-1.5">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search OCR blocks, fields, or pages…"
              aria-label="Search within document"
              className="w-full h-8 pl-8 pr-3 rounded-lg border border-black/[0.08] dark:border-white/[0.1] bg-neutral-50 dark:bg-white/[0.04] text-xs text-neutral-900 dark:text-neutral-100 focus:outline-none focus:ring-1 focus:ring-[#C83E14]"
            />
          </div>
          {searchQuery.trim() && (
            <div className="text-xs text-neutral-500 dark:text-neutral-400 space-y-1">
              <div className="font-mono tabular-nums">
                {searchMatches.length} {searchMatches.length === 1 ? 'match' : 'matches'} across document
              </div>
              {searchMatches.slice(0, 3).map((m, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => onSelectPageIndex(m.pageNumber - 1)}
                  className="w-full text-left px-2.5 py-1.5 rounded-md bg-neutral-50 dark:bg-white/[0.04] hover:bg-[#C83E14]/10 text-[11px] text-neutral-700 dark:text-neutral-200 cursor-pointer"
                >
                  <span className="font-mono font-semibold text-[#C83E14] dark:text-[#F49342] mr-1.5">
                    P{m.pageNumber}
                  </span>
                  {m.snippet}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* 4-Mode OCR Sub-Navigation */}
        <div className="grid grid-cols-4 gap-1 p-1 rounded-lg bg-neutral-100 dark:bg-white/[0.06]">
          {(
            [
              { id: 'blocks', label: `Blocks (${blocks.length})` },
              { id: 'fields', label: `Fields (${structuredFieldRows.length})` },
              { id: 'tables', label: `Tables (${doc.intelligence.tables.length})` },
              { id: 'transcript', label: 'Transcript' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubView(tab.id)}
              className={`min-h-[30px] px-1.5 py-1 rounded-md text-[11px] font-semibold transition-colors truncate cursor-pointer ${
                subView === tab.id
                  ? 'bg-white dark:bg-[#1F1A1A] text-neutral-950 dark:text-white shadow-2xs'
                  : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-950 dark:hover:text-white'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Sub-View Content Body */}
      <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
        {/* 1. LIVE BLOCKS SUB-VIEW */}
        {subView === 'blocks' && (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between text-[11px] text-neutral-500 dark:text-neutral-400">
              <span>Click any spatial block to highlight on scan or copy line</span>
              <button
                type="button"
                onClick={() =>
                  void copyValue('copy-md-all', markdownOutput, 'structured Markdown')
                }
                className="font-semibold text-[#C83E14] dark:text-[#F49342] hover:underline cursor-pointer"
              >
                {copiedKey === 'copy-md-all' ? 'Copied MD' : 'Copy as Markdown'}
              </button>
            </div>

            {filteredBlocks.length === 0 ? (
              <div className="p-6 rounded-xl border border-dashed border-neutral-300 dark:border-neutral-700 text-center space-y-2">
                <ScanText className="w-6 h-6 mx-auto text-neutral-400" />
                <p className="text-xs font-semibold text-neutral-800 dark:text-neutral-200">
                  No OCR blocks extracted yet
                </p>
                <p className="text-[11px] text-neutral-500">
                  Click &ldquo;Run AI OCR &amp; Classify&rdquo; above or switch to Transcript to enter text.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-black/[0.06] dark:divide-white/[0.07] border border-black/[0.06] dark:border-white/[0.08] rounded-xl overflow-hidden bg-white dark:bg-[#171414]">
                {filteredBlocks.map((blk) => {
                  const isSelected = selectedBlockId === blk.id;
                  const isCopied = copiedKey === blk.id;
                  return (
                    <div
                      key={blk.id}
                      onMouseEnter={() => onSelectBlock(blk.id)}
                      onClick={() => {
                        onSelectBlock(blk.id);
                        void copyValue(blk.id, blk.value ?? blk.text, `Line ${blk.lineNumber}`);
                      }}
                      className={`p-2.5 transition-colors cursor-pointer flex items-start justify-between gap-2.5 ${
                        isSelected
                          ? 'bg-[#C83E14]/[0.08] dark:bg-[#E0531E]/20'
                          : 'hover:bg-neutral-50 dark:hover:bg-white/[0.03]'
                      }`}
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-1.5 text-[10px] font-mono tabular-nums text-neutral-500 dark:text-neutral-400">
                          <span className="font-semibold text-neutral-700 dark:text-neutral-300">
                            L{blk.lineNumber}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span
                            className={
                              blk.category === 'heading'
                                ? 'font-semibold text-[#C83E14] dark:text-[#F49342]'
                                : blk.category === 'amount'
                                ? 'font-semibold text-emerald-700 dark:text-emerald-400'
                                : 'text-neutral-500 dark:text-neutral-400'
                            }
                          >
                            {CATEGORY_LABELS[blk.category]}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{Math.round(blk.confidence * 100)}% conf</span>
                        </div>

                        {blk.key && blk.value ? (
                          <div className="flex items-baseline justify-between gap-2 text-xs">
                            <span className="text-neutral-500 dark:text-neutral-400">{blk.key}</span>
                            <span className="font-mono font-semibold tabular-nums text-neutral-950 dark:text-white text-right">
                              {blk.value}
                            </span>
                          </div>
                        ) : (
                          <div
                            className={`text-xs leading-snug break-words ${
                              blk.category === 'heading'
                                ? 'font-display font-semibold text-neutral-950 dark:text-white'
                                : blk.category === 'table'
                                ? 'font-mono text-[11px] text-neutral-800 dark:text-neutral-200'
                                : 'text-neutral-800 dark:text-neutral-200'
                            }`}
                          >
                            {blk.text}
                          </div>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void copyValue(blk.id, blk.value ?? blk.text, `Line ${blk.lineNumber}`);
                        }}
                        aria-label={`Copy line ${blk.lineNumber}`}
                        className="shrink-0 px-2 py-1 rounded text-[11px] font-mono text-neutral-500 hover:text-neutral-950 dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.08] cursor-pointer"
                      >
                        {isCopied ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* 2. SMART FIELDS & ENTITIES SUB-VIEW */}
        {subView === 'fields' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between text-[11px] text-neutral-500 dark:text-neutral-400">
              <span>Detected Key-Values &amp; Entities (Click row to copy)</span>
              {structuredFieldRows.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const json = JSON.stringify(
                      Object.fromEntries(structuredFieldRows.map((r) => [r.label, r.value])),
                      null,
                      2
                    );
                    void copyValue('fields-json', json, 'fields as JSON');
                  }}
                  className="font-semibold text-[#C83E14] dark:text-[#F49342] hover:underline cursor-pointer"
                >
                  {copiedKey === 'fields-json' ? 'Copied JSON' : 'Copy JSON'}
                </button>
              )}
            </div>

            {structuredFieldRows.length === 0 ? (
              <div className="p-6 rounded-xl border border-dashed border-neutral-300 dark:border-neutral-700 text-center text-xs text-neutral-500">
                No structured key-value fields or entities detected on this page.
              </div>
            ) : (
              <div className="border border-black/[0.06] dark:border-white/[0.08] rounded-xl overflow-hidden divide-y divide-black/[0.05] dark:divide-white/[0.06] bg-white dark:bg-[#171414]">
                {structuredFieldRows.map((row) => (
                  <button
                    key={row.id}
                    type="button"
                    onClick={() => void copyValue(row.id, row.value, row.label)}
                    className="w-full min-h-[38px] px-3 py-2 flex items-center justify-between gap-3 hover:bg-neutral-50 dark:hover:bg-white/[0.04] text-left transition-colors cursor-pointer"
                  >
                    <div className="min-w-0">
                      <span className="text-xs font-medium text-neutral-700 dark:text-neutral-300 truncate block">
                        {row.label}
                      </span>
                      <span className="text-[10px] text-neutral-400">{row.group}</span>
                    </div>
                    <span className="font-mono text-xs font-semibold tabular-nums text-neutral-950 dark:text-white truncate max-w-[190px]">
                      {copiedKey === row.id ? 'Copied ✓' : row.value}
                    </span>
                  </button>
                ))}
              </div>
            )}

            {/* Form Field Audit Check */}
            {doc.intelligence.formFields && doc.intelligence.formFields.length > 0 && (
              <div className="space-y-1.5 pt-2 border-t border-black/[0.06] dark:border-white/[0.08]">
                <div className="text-xs font-semibold text-neutral-800 dark:text-neutral-200 flex items-center gap-1.5">
                  <ListChecks className="w-3.5 h-3.5 text-[#C83E14]" />
                  Form Completion Check
                </div>
                <div className="border border-black/[0.06] dark:border-white/[0.08] rounded-xl divide-y divide-black/[0.05] dark:divide-white/[0.06] overflow-hidden">
                  {doc.intelligence.formFields.slice(0, 10).map((ff, i) => (
                    <div
                      key={i}
                      className="px-3 py-2 flex items-center justify-between text-xs bg-white dark:bg-[#171414]"
                    >
                      <span className="text-neutral-600 dark:text-neutral-400 truncate max-w-[150px]">
                        {ff.label}
                      </span>
                      <span
                        className={`font-mono tabular-nums truncate max-w-[150px] ${
                          ff.filled
                            ? 'text-neutral-900 dark:text-neutral-100 font-medium'
                            : 'text-amber-600 dark:text-amber-400'
                        }`}
                      >
                        {ff.filled ? ff.value : 'Unfilled'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* 3. TABLES & SPREADSHEET GRID SUB-VIEW */}
        {subView === 'tables' && (
          <div className="space-y-3">
            {doc.intelligence.tables.length === 0 ? (
              <div className="p-6 rounded-xl border border-dashed border-neutral-300 dark:border-neutral-700 text-center space-y-2.5">
                <Table2 className="w-6 h-6 mx-auto text-neutral-400" />
                <p className="text-xs font-semibold text-neutral-800 dark:text-neutral-200">
                  No structured tables detected on this page
                </p>
                <p className="text-[11px] text-neutral-500">
                  Pipe-delimited (`|`) or multi-column line items are automatically parsed into exportable spreadsheets.
                </p>
              </div>
            ) : (
              doc.intelligence.tables.map((tbl, idx) => (
                <div
                  key={idx}
                  className="space-y-2 border border-black/[0.06] dark:border-white/[0.08] rounded-xl p-3 bg-white dark:bg-[#171414]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-neutral-900 dark:text-white inline-flex items-center gap-1.5">
                      <Table2 className="w-3.5 h-3.5 text-[#C83E14]" />
                      {tbl.title || `Table ${idx + 1}`}
                    </span>
                    <div className="flex items-center gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => {
                          const tsv = [
                            tbl.headers.join('\t'),
                            ...tbl.rows.map((r) => r.join('\t')),
                          ].join('\n');
                          void copyValue(`tbl-tsv-${idx}`, tsv, 'table (TSV)');
                        }}
                        className="font-medium text-neutral-600 dark:text-neutral-300 hover:text-neutral-950 dark:hover:text-white cursor-pointer"
                      >
                        {copiedKey === `tbl-tsv-${idx}` ? 'Copied' : 'Copy TSV'}
                      </button>
                      <span className="text-neutral-300" aria-hidden="true">
                        ·
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          triggerFileDownload(
                            tableToCsv(tbl),
                            `${doc.title.replace(/\.pdf$/i, '')}_table_${idx + 1}.csv`,
                            'text/csv'
                          )
                        }
                        className="font-semibold text-[#C83E14] dark:text-[#F49342] hover:underline cursor-pointer"
                      >
                        Download CSV
                      </button>
                      <span className="text-neutral-300" aria-hidden="true">
                        ·
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          const bytes = buildXlsxFromDocument(doc);
                          triggerFileDownload(
                            bytes,
                            `${doc.title.replace(/\.pdf$/i, '')}.xlsx`,
                            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
                          );
                          onShowToast('Exported Excel (.xlsx)');
                        }}
                        className="inline-flex items-center gap-1 font-medium text-neutral-700 dark:text-neutral-200 hover:underline cursor-pointer"
                      >
                        <FileSpreadsheet className="w-3 h-3 text-emerald-600" />
                        XLSX
                      </button>
                    </div>
                  </div>

                  <div className="overflow-x-auto rounded-lg border border-black/[0.06] dark:border-white/[0.08]">
                    <table className="w-full text-[11px] text-left border-collapse">
                      <thead className="bg-neutral-50 dark:bg-white/[0.04] border-b border-black/[0.06] dark:border-white/[0.08]">
                        <tr>
                          {tbl.headers.map((h, hi) => (
                            <th
                              key={hi}
                              className={`px-2.5 py-2 font-semibold text-neutral-800 dark:text-neutral-200 ${
                                hi > 0 ? 'text-right' : 'text-left'
                              }`}
                            >
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-black/[0.05] dark:divide-white/[0.06] font-mono tabular-nums">
                        {tbl.rows.map((r, ri) => (
                          <tr
                            key={ri}
                            className="hover:bg-neutral-50/80 dark:hover:bg-white/[0.03]"
                          >
                            {r.map((cell, ci) => (
                              <td
                                key={ci}
                                className={`px-2.5 py-1.5 text-neutral-700 dark:text-neutral-300 ${
                                  ci > 0 ? 'text-right' : 'text-left'
                                }`}
                              >
                                {cell}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* 4. EDITABLE TRANSCRIPT & MARKDOWN SUB-VIEW */}
        {subView === 'transcript' && (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="ocr-text-editor"
                className="text-xs font-semibold text-neutral-800 dark:text-neutral-200"
              >
                Page {activePage.pageNumber} Extracted Text
              </label>

              <div className="flex items-center gap-1.5 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    const cleaned = cleanOcrTranscript(activePage.ocrText);
                    onOcrTextChange(cleaned);
                    onShowToast('Cleaned OCR whitespace & currency formatting');
                  }}
                  className="px-2 py-1 rounded border border-black/[0.08] dark:border-white/[0.12] text-[11px] font-medium text-neutral-700 dark:text-neutral-200 hover:bg-black/[0.04] inline-flex items-center gap-1 cursor-pointer"
                >
                  <Wand2 className="w-3 h-3 text-[#C83E14]" />
                  Auto-Clean
                </button>
                <button
                  type="button"
                  onClick={() => setShowFindReplace((v) => !v)}
                  className={`px-2 py-1 rounded border text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer ${
                    showFindReplace
                      ? 'border-[#C83E14] text-[#C83E14]'
                      : 'border-black/[0.08] dark:border-white/[0.12] text-neutral-700 dark:text-neutral-200'
                  }`}
                >
                  <Replace className="w-3 h-3" />
                  Replace
                </button>
                <button
                  type="button"
                  onClick={() => setShowMarkdownPreview((v) => !v)}
                  className={`px-2 py-1 rounded border text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer ${
                    showMarkdownPreview
                      ? 'border-[#C83E14] text-[#C83E14]'
                      : 'border-black/[0.08] dark:border-white/[0.12] text-neutral-700 dark:text-neutral-200'
                  }`}
                >
                  <FileCode2 className="w-3 h-3" />
                  {showMarkdownPreview ? 'Edit Raw' : 'Markdown'}
                </button>
              </div>
            </div>

            {showFindReplace && (
              <div className="p-2.5 rounded-lg bg-neutral-50 dark:bg-white/[0.04] border border-black/[0.06] dark:border-white/[0.08] flex flex-wrap items-center gap-2 text-xs">
                <input
                  type="text"
                  value={findTerm}
                  onChange={(e) => setFindTerm(e.target.value)}
                  placeholder="Find text…"
                  aria-label="Find text in OCR transcript"
                  className="h-7 px-2 rounded border border-black/10 dark:border-white/15 bg-white dark:bg-neutral-900 text-xs flex-1 min-w-[100px]"
                />
                <input
                  type="text"
                  value={replaceTerm}
                  onChange={(e) => setReplaceTerm(e.target.value)}
                  placeholder="Replace with…"
                  aria-label="Replacement text"
                  className="h-7 px-2 rounded border border-black/10 dark:border-white/15 bg-white dark:bg-neutral-900 text-xs flex-1 min-w-[100px]"
                />
                <button
                  type="button"
                  onClick={handleReplaceAll}
                  className="h-7 px-2.5 rounded bg-[#0B0B0D] dark:bg-[#E0531E] text-white text-[11px] font-semibold cursor-pointer"
                >
                  Replace All
                </button>
              </div>
            )}

            {showMarkdownPreview ? (
              <div className="space-y-2">
                <pre className="w-full p-3 rounded-xl border border-black/[0.08] dark:border-white/[0.1] bg-neutral-50 dark:bg-[#0D0B0B] text-[11px] font-mono leading-relaxed text-neutral-800 dark:text-neutral-200 whitespace-pre-wrap overflow-x-auto max-h-[340px]">
                  {markdownOutput}
                </pre>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      triggerFileDownload(
                        markdownOutput,
                        `${doc.title.replace(/\.pdf$/i, '')}.md`,
                        'text/markdown'
                      );
                      onShowToast('Exported Markdown (.md)');
                    }}
                    className="min-h-[32px] px-3 py-1 rounded-lg bg-[#0B0B0D] dark:bg-[#E0531E] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download .MD
                  </button>
                </div>
              </div>
            ) : (
              <textarea
                id="ocr-text-editor"
                rows={12}
                value={activePage.ocrText}
                onChange={(e) => onOcrTextChange(e.target.value)}
                placeholder="Run AI OCR to extract text from this scan, or paste/edit text here…"
                className="w-full p-3 rounded-xl border border-black/[0.08] dark:border-white/[0.1] bg-neutral-50 dark:bg-[#0D0B0B] text-xs font-mono leading-relaxed text-neutral-900 dark:text-neutral-100 focus:outline-none focus:ring-2 focus:ring-[#C83E14]"
              />
            )}

            <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-neutral-500 dark:text-neutral-400">
              <span>
                {metrics.lineCount} lines · {metrics.wordCount} words · {metrics.charCount} chars
              </span>
              <span>Synced with searchable PDF layer</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
