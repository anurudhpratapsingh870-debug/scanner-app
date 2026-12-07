import React, { useMemo, useState } from 'react';
import {
  Download,
  FileText,
  Languages,
  Send,
  ShieldAlert,
  Sparkles,
  Table2,
} from 'lucide-react';
import type { DocumentRecord, TableData, UserSettings } from '../types/document';
import {
  runCloudDocumentQa,
  runCloudExtractTables,
  runCloudSummary,
  runCloudTranslate,
} from '../services/aiService';
import { checkEntitlement } from '../entitlements/entitlementManager';
import { tableToCsv } from '../ocr/localIntelligence';
import { triggerFileDownload } from '../pdf/pdfEngine';

interface AiAssistantViewProps {
  documents: DocumentRecord[];
  settings: UserSettings;
  onUpdateDocument: (doc: DocumentRecord) => void;
  onIncrementUsage: (field: 'aiAssistantQueriesThisMonth') => void;
  onRequestCloudConsent: () => Promise<boolean>;
}

interface ChatMessage {
  role: 'user' | 'assistant';
  text: string;
  citations?: string[];
}

export const AiAssistantView: React.FC<AiAssistantViewProps> = ({
  documents,
  settings,
  onUpdateDocument,
  onIncrementUsage,
  onRequestCloudConsent,
}) => {
  const activeDocs = useMemo(() => documents.filter((d) => !d.trashed), [documents]);
  const [selectedDocId, setSelectedDocId] = useState<string>(activeDocs[0]?.id ?? '');
  const [mode, setMode] = useState<'qa' | 'summary' | 'translate' | 'tables'>('qa');

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [question, setQuestion] = useState('');
  const [summaryData, setSummaryData] = useState<{
    summary: string;
    keyPoints: string[];
    actionItems: string[];
  } | null>(null);
  const [targetLang, setTargetLang] = useState('Spanish');
  const [translation, setTranslation] = useState<{
    detectedSourceLanguage: string;
    translatedText: string;
  } | null>(null);
  const [extractedTables, setExtractedTables] = useState<TableData[]>([]);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedDoc = activeDocs.find((d) => d.id === selectedDocId) ?? activeDocs[0];
  const combinedText = selectedDoc ? selectedDoc.pages.map((p) => p.ocrText).join('\n\n').trim() : '';

  const ensureCloudReady = async (): Promise<boolean> => {
    setError(null);
    if (settings.offlineOnlyMode) {
      setError('Offline-Only Mode is enabled. Turn it off in Profile to use Cloud AI features.');
      return false;
    }
    const entitlement = checkEntitlement(settings.subscriptionTier, 'ai_assistant', settings.usage);
    if (!entitlement.allowed) {
      setError(entitlement.reason || 'AI Assistant monthly allowance reached.');
      return false;
    }
    if (!settings.cloudAiConsent) {
      return onRequestCloudConsent();
    }
    return true;
  };

  const handleAsk = async (promptText?: string) => {
    const q = (promptText ?? question).trim();
    if (!q || !selectedDoc) return;
    if (!combinedText) {
      setError('Selected document has no extracted OCR text yet. Run OCR in the Document Editor first.');
      return;
    }
    if (!(await ensureCloudReady())) return;

    const nextHistory = [...messages, { role: 'user' as const, text: q }];
    setMessages(nextHistory);
    setQuestion('');
    setLoading(true);
    try {
      const res = await runCloudDocumentQa(q, selectedDoc.title, combinedText, nextHistory);
      setMessages([...nextHistory, { role: 'assistant', text: res.answer, citations: res.citations }]);
      onIncrementUsage('aiAssistantQueriesThisMonth');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reach Cloud AI');
    } finally {
      setLoading(false);
    }
  };

  const handleSummarize = async () => {
    if (!selectedDoc || !combinedText) {
      setError('Selected document needs OCR text before summarizing.');
      return;
    }
    if (!(await ensureCloudReady())) return;
    setLoading(true);
    try {
      const res = await runCloudSummary(combinedText, selectedDoc.title);
      setSummaryData(res);
      onUpdateDocument({
        ...selectedDoc,
        intelligence: {
          ...selectedDoc.intelligence,
          summary: res.summary,
          keyPoints: res.keyPoints,
          analyzedBy: 'cloud-ai',
          lastAnalyzedAt: Date.now(),
        },
      });
      onIncrementUsage('aiAssistantQueriesThisMonth');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Summarization failed');
    } finally {
      setLoading(false);
    }
  };

  const handleTranslate = async () => {
    if (!selectedDoc || !combinedText) {
      setError('Selected document needs OCR text before translating.');
      return;
    }
    if (!(await ensureCloudReady())) return;
    setLoading(true);
    try {
      const res = await runCloudTranslate(combinedText, targetLang);
      setTranslation(res);
      onIncrementUsage('aiAssistantQueriesThisMonth');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Translation failed');
    } finally {
      setLoading(false);
    }
  };

  const handleExtractTables = async () => {
    if (!selectedDoc) return;
    if (!(await ensureCloudReady())) return;
    setLoading(true);
    try {
      const res = await runCloudExtractTables(combinedText, selectedDoc.pages[0]?.processedDataUrl);
      setExtractedTables(res.tables ?? []);
      if (res.tables?.length) {
        onUpdateDocument({
          ...selectedDoc,
          intelligence: {
            ...selectedDoc.intelligence,
            tables: res.tables,
          },
        });
      }
      onIncrementUsage('aiAssistantQueriesThisMonth');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Table extraction failed');
    } finally {
      setLoading(false);
    }
  };

  const tablesToShow = extractedTables.length > 0 ? extractedTables : selectedDoc?.intelligence.tables ?? [];

  return (
    <div className="space-y-6 pb-24 lg:pb-10">
      {/* Transparent Cloud Privacy Disclosure */}
      <div className="p-4 rounded-2xl border border-black/[0.05] dark:border-white/[0.08] bg-white dark:bg-[#171414] flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-3 max-w-2xl">
          <ShieldAlert className="w-5 h-5 text-[#C83E14] dark:text-[#F49342] shrink-0 mt-0.5" />
          <div className="text-xs text-neutral-600 dark:text-neutral-300 leading-relaxed">
            <strong className="text-neutral-950 dark:text-neutral-100">Optional Cloud AI Processing:</strong> Core scanning, enhancement, local entity extraction, and PDF export run entirely on your device. Documents are only sent to Cloud AI when you explicitly trigger an AI action below.
          </div>
        </div>
        <span className="text-xs font-medium text-neutral-500 dark:text-neutral-400 whitespace-nowrap">
          {settings.offlineOnlyMode
            ? 'Offline Mode Active'
            : settings.cloudAiConsent
            ? 'Cloud AI Consent: Granted'
            : 'Consent requested before upload'}
        </span>
      </div>

      {/* Document Picker & Mode Switch */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-3 flex-1 max-w-md">
          <label htmlFor="ai-doc-select" className="text-xs font-semibold text-slate-600 dark:text-slate-400 whitespace-nowrap">
            Active Document
          </label>
          <select
            id="ai-doc-select"
            value={selectedDoc?.id ?? ''}
            onChange={(e) => {
              setSelectedDocId(e.target.value);
              setMessages([]);
              setSummaryData(null);
              setTranslation(null);
              setExtractedTables([]);
              setError(null);
            }}
            className="flex-1 h-10 px-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100"
          >
            {activeDocs.map((d) => (
              <option key={d.id} value={d.id}>
                {d.title} ({d.docType} · {d.pages.length}p)
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-1 p-1 rounded-2xl bg-black/[0.05] dark:bg-white/[0.06] overflow-x-auto">
          {(
            [
              { id: 'qa', label: 'Ask Document', icon: Sparkles },
              { id: 'summary', label: 'Summarize', icon: FileText },
              { id: 'translate', label: 'Translate', icon: Languages },
              { id: 'tables', label: 'Tables & CSV', icon: Table2 },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setMode(tab.id);
                  setError(null);
                }}
                className={`min-h-[36px] px-3 py-1.5 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
                  mode === tab.id
                    ? 'bg-[#0B0B0D] dark:bg-[#E0531E] text-white shadow-xs'
                    : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-950 dark:hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {error && (
        <div className="p-3.5 rounded-2xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {/* Main Assistant Surface */}
      <section className="rounded-3xl border border-black/[0.05] dark:border-white/[0.08] bg-white dark:bg-[#171414] p-6">
        {!selectedDoc ? (
          <div className="py-10 text-center text-sm text-slate-500">
            Scan or import a document first to analyze it here.
          </div>
        ) : mode === 'qa' ? (
          <div className="space-y-4">
            <div className="space-y-3 min-h-[260px] max-h-[420px] overflow-y-auto pr-1">
              {messages.length === 0 ? (
                <div className="py-8 space-y-4">
                  <p className="text-sm text-slate-600 dark:text-slate-400">
                    Ask any question about <strong className="text-slate-900 dark:text-slate-100">{selectedDoc.title}</strong>. Answers are grounded strictly in the document’s extracted text with verbatim citations.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {[
                      'What is the total amount due and due date?',
                      'List all key terms, contacts, and obligations.',
                      'Are there any missing or empty details?',
                    ].map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        onClick={() => void handleAsk(prompt)}
                        className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-300 hover:border-blue-600 hover:text-blue-700 dark:hover:text-blue-400 transition-colors cursor-pointer"
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                messages.map((m, idx) => (
                  <div
                    key={idx}
                    className={`p-3.5 rounded-xl text-sm leading-relaxed ${
                      m.role === 'user'
                        ? 'bg-[#0B0B0D] dark:bg-[#E0531E] text-white ml-auto max-w-xl'
                        : 'bg-[#F4F4F6] dark:bg-white/[0.04] border border-black/[0.05] dark:border-white/[0.08] text-neutral-800 dark:text-neutral-200 max-w-2xl'
                    }`}
                  >
                    <div className="whitespace-pre-wrap">{m.text}</div>
                    {m.citations && m.citations.length > 0 && (
                      <div className="mt-2.5 pt-2 border-t border-slate-200 dark:border-slate-800 space-y-1">
                        <div className="text-[11px] font-semibold text-slate-500">Document Citations</div>
                        {m.citations.map((c, ci) => (
                          <div key={ci} className="text-xs font-mono text-slate-600 dark:text-slate-400">
                            “{c}”
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleAsk();
              }}
              className="flex items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800"
            >
              <input
                type="text"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder={`Ask a question about ${selectedDoc.title}…`}
                aria-label="Ask document question"
                className="flex-1 h-11 px-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              />
              <button
                type="submit"
                disabled={loading || !question.trim()}
                className="min-h-[44px] px-4 rounded-xl bg-[#0B0B0D] dark:bg-[#E0531E] hover:bg-neutral-800 dark:hover:bg-[#C83E14] disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer"
              >
                <Send className="w-4 h-4" />
                {loading ? 'Thinking…' : 'Ask'}
              </button>
            </form>
          </div>
        ) : mode === 'summary' ? (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Executive Summary & Action Items
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Generates a structured brief grounded in {selectedDoc.title}.
                </p>
              </div>
              <button
                type="button"
                disabled={loading}
                onClick={() => void handleSummarize()}
                className="min-h-[40px] px-4 py-2 rounded-lg bg-[#0B0B0D] dark:bg-[#E0531E] hover:bg-neutral-800 dark:hover:bg-[#C83E14] disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
              >
                {loading ? 'Summarizing…' : 'Generate Summary'}
              </button>
            </div>

            {summaryData ? (
              <div className="space-y-4 pt-2">
                <p className="text-sm text-slate-800 dark:text-slate-200 leading-relaxed">
                  {summaryData.summary}
                </p>
                {summaryData.keyPoints?.length > 0 && (
                  <div className="space-y-1.5">
                    <h4 className="text-xs font-semibold text-slate-600 dark:text-slate-400">Key Points</h4>
                    <ul className="list-disc pl-5 space-y-1 text-sm text-slate-700 dark:text-slate-300">
                      {summaryData.keyPoints.map((kp, i) => (
                        <li key={i}>{kp}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {summaryData.actionItems?.length > 0 && (
                  <div className="space-y-1.5">
                    <h4 className="text-xs font-semibold text-slate-600 dark:text-slate-400">Action Items</h4>
                    <ul className="list-disc pl-5 space-y-1 text-sm text-slate-700 dark:text-slate-300">
                      {summaryData.actionItems.map((ai, i) => (
                        <li key={i}>{ai}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            ) : (
              <p className="text-sm text-slate-500 dark:text-slate-400 py-6">
                Click “Generate Summary” to condense this document into key points and action items.
              </p>
            )}
          </div>
        ) : mode === 'translate' ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <label htmlFor="translate-lang" className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                  Target Language
                </label>
                <select
                  id="translate-lang"
                  value={targetLang}
                  onChange={(e) => setTargetLang(e.target.value)}
                  className="h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                >
                  {['Spanish', 'French', 'German', 'Hindi', 'Japanese', 'Chinese (Simplified)', 'Arabic', 'Portuguese'].map(
                    (l) => (
                      <option key={l} value={l}>
                        {l}
                      </option>
                    )
                  )}
                </select>
              </div>
              <button
                type="button"
                disabled={loading}
                onClick={() => void handleTranslate()}
                className="min-h-[38px] px-4 py-2 rounded-lg bg-[#0B0B0D] dark:bg-[#E0531E] hover:bg-neutral-800 dark:hover:bg-[#C83E14] disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
              >
                {loading ? 'Translating…' : `Translate to ${targetLang}`}
              </button>
            </div>

            {translation ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span>Detected source: {translation.detectedSourceLanguage}</span>
                  <button
                    type="button"
                    onClick={() =>
                      triggerFileDownload(
                        translation.translatedText,
                        `${selectedDoc.title.replace(/\.pdf$/i, '')}_${targetLang}.txt`,
                        'text/plain'
                      )
                    }
                    className="text-blue-700 dark:text-blue-400 font-medium hover:underline cursor-pointer"
                  >
                    Download .txt
                  </button>
                </div>
                <pre className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-sm whitespace-pre-wrap font-sans leading-relaxed text-slate-800 dark:text-slate-200">
                  {translation.translatedText}
                </pre>
              </div>
            ) : (
              <p className="text-sm text-slate-500 dark:text-slate-400 py-6">
                Choose a target language and click Translate to convert the document text while preserving figures and structure.
              </p>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Structured Table & Spreadsheet Extraction
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Locally detected tables appear instantly; run Cloud AI extraction for complex visual grids.
                </p>
              </div>
              <button
                type="button"
                disabled={loading}
                onClick={() => void handleExtractTables()}
                className="min-h-[38px] px-4 py-2 rounded-lg bg-[#0B0B0D] dark:bg-[#E0531E] hover:bg-neutral-800 dark:hover:bg-[#C83E14] disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
              >
                {loading ? 'Extracting…' : 'AI Extract Tables'}
              </button>
            </div>

            {tablesToShow.length === 0 ? (
              <p className="text-sm text-slate-500 dark:text-slate-400 py-6">
                No structured tables detected yet in {selectedDoc.title}. Try selecting Invoice_2026_089.pdf or click AI Extract Tables.
              </p>
            ) : (
              <div className="space-y-4">
                {tablesToShow.map((tbl, idx) => (
                  <div key={idx} className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {tbl.title || `Table ${idx + 1}`}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          triggerFileDownload(
                            tableToCsv(tbl),
                            `${selectedDoc.title.replace(/\.pdf$/i, '')}_table_${idx + 1}.csv`,
                            'text/csv'
                          )
                        }
                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Export CSV
                      </button>
                    </div>
                    <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
                      <table className="w-full text-xs text-left">
                        <thead className="bg-slate-50 dark:bg-slate-800">
                          <tr>
                            {tbl.headers.map((h, i) => (
                              <th key={i} className="px-3 py-2 font-semibold text-slate-700 dark:text-slate-200">
                                {h}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
                          {tbl.rows.map((row, ri) => (
                            <tr key={ri}>
                              {row.map((cell, ci) => (
                                <td key={ci} className="px-3 py-2 text-slate-700 dark:text-slate-300">
                                  {cell}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
};
