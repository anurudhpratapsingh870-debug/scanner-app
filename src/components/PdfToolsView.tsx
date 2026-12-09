import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  Download,
  FileDiff,
  FileDown,
  FileImage,
  FileSearch,
  FileSpreadsheet,
  Layers,
  Lock,
  PenTool,
  Receipt,
  ScanLine,
  Scissors,
  Trash2,
  Upload,
} from 'lucide-react';
import { UpgradeToolsPanel } from './UpgradeToolsPanel';
import { OpticalCaptureLabPanel } from './OpticalCaptureLabPanel';
import type { DocumentRecord, ScanPage, SignatureAsset, UserSettings } from '../types/document';
import {
  buildPdfFromDocument,
  inspectPdfMetadata,
  mergePdfBytes,
  parsePageRanges,
  splitPdfBytes,
  triggerFileDownload,
  type PdfMetadataInfo,
} from '../pdf/pdfEngine';
import { computeTextDiff } from '../ocr/localIntelligence';
import { checkEntitlement } from '../entitlements/entitlementManager';
import { formatBytes, hydrateDocumentPages } from '../storage/documentDb';

interface PdfToolsViewProps {
  documents: DocumentRecord[];
  signatures: SignatureAsset[];
  settings: UserSettings;
  initialTool?: string;
  onSaveSignature: (sig: SignatureAsset) => void;
  onDeleteSignature: (id: string) => void;
  onImportImagesAsDoc: (files: FileList) => void;
  onCreateDocumentFromPages: (pages: ScanPage[], titleHint: string, openInEditor: boolean) => void;
}

type ToolId =
  | 'optical_lab'
  | 'office'
  | 'idbook'
  | 'expenses'
  | 'merge'
  | 'split'
  | 'compress'
  | 'img2pdf'
  | 'pdf2img'
  | 'sign'
  | 'compare'
  | 'metadata';

export const PdfToolsView: React.FC<PdfToolsViewProps> = ({
  documents,
  signatures,
  settings,
  initialTool,
  onSaveSignature,
  onDeleteSignature,
  onImportImagesAsDoc,
  onCreateDocumentFromPages,
}) => {
  const activeDocs = useMemo(() => documents.filter((d) => !d.trashed), [documents]);
  const validTools: ToolId[] = [
    'optical_lab',
    'office',
    'idbook',
    'expenses',
    'merge',
    'split',
    'compress',
    'img2pdf',
    'pdf2img',
    'sign',
    'compare',
    'metadata',
  ];
  const [activeTool, setActiveTool] = useState<ToolId>(
    initialTool && validTools.includes(initialTool as ToolId)
      ? (initialTool as ToolId)
      : 'optical_lab'
  );

  // Merge state
  const [mergeSelectedIds, setMergeSelectedIds] = useState<string[]>(() =>
    activeDocs.slice(0, 2).map((d) => d.id)
  );
  const [mergeExternalFiles, setMergeExternalFiles] = useState<File[]>([]);

  // Split state
  const [splitDocId, setSplitDocId] = useState<string>(activeDocs[0]?.id ?? '');
  const [splitRange, setSplitRange] = useState('1');

  // Compress state
  const [compressDocId, setCompressDocId] = useState<string>(activeDocs[0]?.id ?? '');
  const [compressPreset, setCompressPreset] = useState<'low' | 'balanced' | 'high'>('low');
  const [compressTargetBytes, setCompressTargetBytes] = useState<number>(0);
  const [compressStats, setCompressStats] = useState<{ before: number; after: number } | null>(null);

  // PDF to images state
  const [imgExportDocId, setImgExportDocId] = useState<string>(activeDocs[0]?.id ?? '');
  const [imgExportFormat, setImgExportFormat] = useState<'image/jpeg' | 'image/png'>('image/jpeg');

  // Compare state (pre-select Contract v1 vs Contract v2 if present!)
  const defaultCompareA =
    activeDocs.find((d) => d.id === 'doc-contract-v1')?.id ?? activeDocs[0]?.id ?? '';
  const defaultCompareB =
    activeDocs.find((d) => d.id === 'doc-contract-v2')?.id ?? activeDocs[1]?.id ?? activeDocs[0]?.id ?? '';
  const [compareIdA, setCompareIdA] = useState<string>(defaultCompareA);
  const [compareIdB, setCompareIdB] = useState<string>(defaultCompareB);

  // Metadata state
  const [metaDocId, setMetaDocId] = useState<string>(activeDocs[0]?.id ?? '');
  const [metaInfo, setMetaInfo] = useState<PdfMetadataInfo | null>(null);

  // Signature pad state
  const sigCanvasRef = useRef<HTMLCanvasElement>(null);
  const [sigDrawing, setSigDrawing] = useState(false);
  const [sigName, setSigName] = useState('Primary Signature');
  const [sigInkColor, setSigInkColor] = useState('#0F172A');

  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const canMergeSplit = checkEntitlement(settings.subscriptionTier, 'pdf_merge_split', settings.usage).allowed;
  const canCompare = checkEntitlement(settings.subscriptionTier, 'document_comparison', settings.usage).allowed;

  useEffect(() => {
    if (
      initialTool &&
      [
        'optical_lab',
        'office',
        'idbook',
        'expenses',
        'merge',
        'split',
        'compress',
        'img2pdf',
        'pdf2img',
        'sign',
        'compare',
        'metadata',
      ].includes(initialTool)
    ) {
      setActiveTool(initialTool as ToolId);
    }
  }, [initialTool]);

  const tools: { id: ToolId; label: string; desc: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: 'optical_lab', label: 'Optical Capture Lab', desc: 'Multi-receipt split & panorama stitch', icon: ScanLine },
    { id: 'expenses', label: 'Expense Tracker', desc: 'Receipts, tax & CSV/XLSX', icon: Receipt },
    { id: 'office', label: 'Word & Excel', desc: 'Export .docx & .xlsx files', icon: FileSpreadsheet },
    { id: 'idbook', label: 'ID & Book Split', desc: '2-side ID A4 & book spread', icon: BookOpen },
    { id: 'merge', label: 'Merge PDFs', desc: 'Combine documents or external PDFs', icon: Layers },
    { id: 'split', label: 'Split PDF', desc: 'Extract specific page ranges', icon: Scissors },
    { id: 'compress', label: 'Compress PDF', desc: 'Reduce size with quality presets', icon: FileDown },
    { id: 'img2pdf', label: 'Images to PDF', desc: 'Convert JPG/PNG batch to PDF', icon: Upload },
    { id: 'pdf2img', label: 'Export to Images', desc: 'Save pages as JPG or PNG', icon: FileImage },
    { id: 'sign', label: 'Signature Creator', desc: 'Draw reusable digital signatures', icon: PenTool },
    { id: 'compare', label: 'Compare Documents', desc: 'Line-by-line version diff', icon: FileDiff },
    { id: 'metadata', label: 'Metadata Inspector', desc: 'Inspect real PDF structure & sizes', icon: FileSearch },
  ];

  // Merge handler
  const handleMerge = async () => {
    setErrorMsg(null);
    setStatusMessage(null);
    if (!canMergeSplit) {
      setErrorMsg('PDF Merge & Split requires Nova Scan Pro.');
      return;
    }
    const chosenDocs = activeDocs.filter((d) => mergeSelectedIds.includes(d.id));
    if (chosenDocs.length + mergeExternalFiles.length < 2) {
      setErrorMsg('Select at least 2 documents or PDF files to merge.');
      return;
    }
    setBusy(true);
    try {
      const binaries: Uint8Array[] = [];
      for (const rawDoc of chosenDocs) {
        const d = await hydrateDocumentPages(rawDoc);
        binaries.push(
          await buildPdfFromDocument(d, {
            quality: 'balanced',
            pageSize: 'A4',
            searchableOcrLayer: true,
            includePageNumbers: false,
            flattenAnnotations: true,
          })
        );
      }
      for (const file of mergeExternalFiles) {
        binaries.push(new Uint8Array(await file.arrayBuffer()));
      }
      const merged = await mergePdfBytes(binaries);
      triggerFileDownload(merged, `Merged_${chosenDocs.length + mergeExternalFiles.length}_Files.pdf`);
      setStatusMessage(`Merged ${binaries.length} PDFs (${formatBytes(merged.byteLength)})`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Merge failed');
    } finally {
      setBusy(false);
    }
  };

  // Split handler
  const handleSplit = async () => {
    setErrorMsg(null);
    setStatusMessage(null);
    if (!canMergeSplit) {
      setErrorMsg('PDF Split requires Nova Scan Pro.');
      return;
    }
    const doc = activeDocs.find((d) => d.id === splitDocId);
    if (!doc) return;
    const indices = parsePageRanges(splitRange, doc.pages.length);
    if (indices.length === 0) {
      setErrorMsg(`Enter valid page numbers between 1 and ${doc.pages.length} (e.g. 1-2).`);
      return;
    }
    setBusy(true);
    try {
      const hydratedDoc = await hydrateDocumentPages(doc);
      const fullBytes = await buildPdfFromDocument(hydratedDoc, {
        quality: 'high',
        pageSize: 'A4',
        searchableOcrLayer: true,
        includePageNumbers: false,
        flattenAnnotations: true,
      });
      const splitBytes = await splitPdfBytes(fullBytes, indices);
      triggerFileDownload(splitBytes, `${doc.title.replace(/\.pdf$/i, '')}_pages_${splitRange.replace(/\s+/g, '')}.pdf`);
      setStatusMessage(`Extracted ${indices.length} page(s) (${formatBytes(splitBytes.byteLength)})`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Split failed');
    } finally {
      setBusy(false);
    }
  };

  // Compress handler
  const handleCompress = async () => {
    setErrorMsg(null);
    setStatusMessage(null);
    const rawDoc = activeDocs.find((d) => d.id === compressDocId);
    if (!rawDoc) return;
    setBusy(true);
    try {
      const doc = await hydrateDocumentPages(rawDoc);
      const origPdf = await buildPdfFromDocument(doc, {
        quality: 'original',
        smartMonochrome: false,
        pageSize: 'A4',
        searchableOcrLayer: false,
        includePageNumbers: false,
        flattenAnnotations: true,
      });
      const compressedPdf = await buildPdfFromDocument(doc, {
        quality: compressPreset,
        targetMaxBytes: compressTargetBytes > 0 ? compressTargetBytes : undefined,
        smartMonochrome: true,
        pageSize: 'A4',
        searchableOcrLayer: true,
        includePageNumbers: false,
        flattenAnnotations: true,
      });
      setCompressStats({ before: origPdf.byteLength, after: compressedPdf.byteLength });
      triggerFileDownload(compressedPdf, `${doc.title.replace(/\.pdf$/i, '')}_${compressPreset}.pdf`);
      setStatusMessage(`Optimized PDF ready (${formatBytes(compressedPdf.byteLength)})`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Compression failed');
    } finally {
      setBusy(false);
    }
  };

  // Export pages to JPG/PNG
  const handleExportImages = async () => {
    const rawDoc = activeDocs.find((d) => d.id === imgExportDocId);
    if (!rawDoc) return;
    setBusy(true);
    try {
      const doc = await hydrateDocumentPages(rawDoc);
      const ext = imgExportFormat === 'image/png' ? 'png' : 'jpg';
      doc.pages.forEach((pg) => {
        const a = document.createElement('a');
        a.href = pg.processedDataUrl || pg.originalDataUrl;
        a.download = `${doc.title.replace(/\.pdf$/i, '')}_page_${pg.pageNumber}.${ext}`;
        a.click();
      });
      setStatusMessage(`Exported ${doc.pages.length} ${ext.toUpperCase()} image(s)`);
    } finally {
      setBusy(false);
    }
  };

  // Metadata inspection
  const handleInspectLibraryDoc = async () => {
    const rawDoc = activeDocs.find((d) => d.id === metaDocId);
    if (!rawDoc) return;
    setBusy(true);
    try {
      const doc = await hydrateDocumentPages(rawDoc);
      const bytes = await buildPdfFromDocument(doc, {
        quality: 'balanced',
        pageSize: 'A4',
        searchableOcrLayer: true,
        includePageNumbers: true,
        flattenAnnotations: true,
      });
      setMetaInfo(await inspectPdfMetadata(bytes));
    } finally {
      setBusy(false);
    }
  };

  const handleInspectUploadedPdf = async (file: File) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      setMetaInfo(await inspectPdfMetadata(bytes));
    } catch {
      setErrorMsg('Unable to parse the uploaded PDF file.');
    } finally {
      setBusy(false);
    }
  };

  // Signature pad drawing
  const startSigDraw = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = sigCanvasRef.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const rect = c.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * c.width;
    const y = ((e.clientY - rect.top) / rect.height) * c.height;
    ctx.strokeStyle = sigInkColor;
    ctx.lineWidth = 3.2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(x, y);
    setSigDrawing(true);
  };

  const moveSigDraw = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!sigDrawing || !sigCanvasRef.current) return;
    const c = sigCanvasRef.current;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const rect = c.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * c.width;
    const y = ((e.clientY - rect.top) / rect.height) * c.height;
    ctx.lineTo(x, y);
    ctx.stroke();
  };

  const clearSigPad = () => {
    const c = sigCanvasRef.current;
    if (!c) return;
    c.getContext('2d')?.clearRect(0, 0, c.width, c.height);
  };

  const saveDrawnSignature = () => {
    const c = sigCanvasRef.current;
    if (!c) return;
    const dataUrl = c.toDataURL('image/png');
    onSaveSignature({
      id: `sig-${Date.now()}`,
      name: sigName.trim() || 'Signature',
      dataUrl,
      createdAt: Date.now(),
    });
    clearSigPad();
    setStatusMessage(`Saved signature "${sigName.trim() || 'Signature'}" — available in Document Editor > Markup & Sign.`);
  };

  // Compute live diff for Document Comparison
  const diffResult = useMemo(() => {
    const docA = activeDocs.find((d) => d.id === compareIdA);
    const docB = activeDocs.find((d) => d.id === compareIdB);
    if (!docA || !docB) return [];
    const textA = docA.pages.map((p) => p.ocrText).join('\n');
    const textB = docB.pages.map((p) => p.ocrText).join('\n');
    return computeTextDiff(textA, textB);
  }, [activeDocs, compareIdA, compareIdB]);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 lg:gap-6 pb-24 lg:pb-10">
      {/* Tool Selector: Compact horizontal rail on mobile, vertical rail on desktop */}
      <aside className="lg:col-span-4 flex lg:flex-col gap-2 overflow-x-auto pb-1 lg:pb-0 -mx-1 px-1 lg:mx-0 lg:px-0">
        {tools.map((t) => {
          const Icon = t.icon;
          const active = activeTool === t.id;
          return (
            <button
              key={t.id}
              type="button"
              aria-current={active ? 'page' : undefined}
              onClick={() => {
                setActiveTool(t.id);
                setStatusMessage(null);
                setErrorMsg(null);
              }}
              className={`shrink-0 lg:w-full text-left px-3 py-2.5 lg:p-3.5 rounded-2xl border flex items-center gap-2.5 lg:gap-3 cursor-pointer transition-colors ${
                active
                  ? 'border-[#C83E14] bg-[#C83E14]/[0.08] dark:bg-[#E0531E]/20'
                  : 'border-black/[0.05] dark:border-white/[0.08] bg-white dark:bg-[#171414] hover:border-black/15 dark:hover:border-white/20'
              }`}
            >
              <div
                className={`w-8 h-8 lg:w-9 lg:h-9 rounded-xl flex items-center justify-center shrink-0 ${
                  active
                    ? 'bg-[#0B0B0D] dark:bg-[#E0531E] text-white'
                    : 'bg-[#F4F4F6] dark:bg-white/[0.07] text-neutral-700 dark:text-neutral-300'
                }`}
              >
                <Icon className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="text-xs lg:text-sm font-semibold text-neutral-950 dark:text-neutral-100 whitespace-nowrap lg:truncate">
                  {t.label}
                </div>
                <div className="hidden lg:block text-xs text-neutral-500 dark:text-neutral-400 truncate">{t.desc}</div>
              </div>
            </button>
          );
        })}
      </aside>

      {/* Right Interactive Tool Workbench */}
      <section className="lg:col-span-8 rounded-3xl border border-black/[0.05] dark:border-white/[0.08] bg-white dark:bg-[#171414] p-4 sm:p-6 space-y-5">
        {errorMsg && (
          <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
            {errorMsg}
          </div>
        )}
        {statusMessage && (
          <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
            <Check className="w-4 h-4 shrink-0" />
            <span>{statusMessage}</span>
          </div>
        )}

        {/* MERGE PDFs */}
        {activeTool === 'merge' && (
          <div className="space-y-4">
            <div>
              <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                Merge PDFs {!canMergeSplit && <Lock className="w-4 h-4 text-slate-400" />}
              </h2>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                Select scanned documents from your library and optionally add external PDF files to combine into one document.
              </p>
            </div>

            <div className="space-y-2">
              {activeDocs.map((doc) => {
                const checked = mergeSelectedIds.includes(doc.id);
                return (
                  <label
                    key={doc.id}
                    className="flex items-center justify-between p-3 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setMergeSelectedIds((prev) =>
                            checked ? prev.filter((id) => id !== doc.id) : [...prev, doc.id]
                          )
                        }
                        className="w-4 h-4 accent-blue-700"
                      />
                      <span className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                        {doc.title}
                      </span>
                    </div>
                    <span className="text-xs font-mono tabular-nums text-slate-500">
                      {doc.pages.length}p · {formatBytes(doc.sizeBytes)}
                    </span>
                  </label>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              <label className="min-h-[40px] px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-2 cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                Add external .pdf ({mergeExternalFiles.length})
                <input
                  type="file"
                  accept="application/pdf"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.length) {
                      setMergeExternalFiles((prev) => [...prev, ...Array.from(e.target.files!)]);
                    }
                  }}
                />
              </label>

              <button
                type="button"
                disabled={busy}
                onClick={() => void handleMerge()}
                className="min-h-[42px] inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-[#0B0B0D] dark:bg-[#E0531E] hover:bg-neutral-800 dark:hover:bg-[#C83E14] disabled:opacity-60 text-white text-sm font-semibold cursor-pointer"
              >
                <Download className="w-4 h-4" />
                {busy ? 'Merging…' : 'Merge & Download PDF'}
              </button>
            </div>
          </div>
        )}

        {/* SPLIT PDF */}
        {activeTool === 'split' && (
          <div className="space-y-4">
            <div>
              <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">Split PDF</h2>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                Extract specific pages or ranges from any document into a new standalone PDF.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="split-doc" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Source Document
                </label>
                <select
                  id="split-doc"
                  value={splitDocId}
                  onChange={(e) => setSplitDocId(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
                >
                  {activeDocs.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.title} ({d.pages.length} {d.pages.length === 1 ? 'page' : 'pages'})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="split-range" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Pages to Extract (e.g. 1 or 1-2, 4)
                </label>
                <input
                  id="split-range"
                  type="text"
                  value={splitRange}
                  onChange={(e) => setSplitRange(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm font-mono"
                />
              </div>
            </div>

            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSplit()}
              className="min-h-[42px] inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-[#0B0B0D] dark:bg-[#E0531E] hover:bg-neutral-800 dark:hover:bg-[#C83E14] text-white text-sm font-semibold cursor-pointer"
            >
              <Scissors className="w-4 h-4" />
              {busy ? 'Splitting…' : 'Split & Download PDF'}
            </button>
          </div>
        )}

        {/* COMPRESS PDF */}
        {activeTool === 'compress' && (
          <div className="space-y-4">
            <div>
              <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">Compress & Optimize PDF</h2>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                Re-encode document pages to shrink email attachment size while keeping text legible.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="compress-doc" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Document
                </label>
                <select
                  id="compress-doc"
                  value={compressDocId}
                  onChange={(e) => setCompressDocId(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
                >
                  {activeDocs.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.title} ({formatBytes(d.sizeBytes)})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="compress-level" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Compression Target
                </label>
                <select
                  id="compress-level"
                  value={compressPreset}
                  onChange={(e) => setCompressPreset(e.target.value as 'low' | 'balanced' | 'high')}
                  className="w-full h-10 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
                >
                  <option value="low">Maximum Compression (1-Bit B&amp;W + Smallest Size)</option>
                  <option value="balanced">Balanced (Recommended)</option>
                  <option value="high">High Quality (Archival)</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label htmlFor="compress-target-cap" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Optional Portal File-Size Limit (Auto-Fit Binary Search)
                </label>
                <select
                  id="compress-target-cap"
                  data-testid="tools-compress-target-cap"
                  value={compressTargetBytes}
                  onChange={(e) => setCompressTargetBytes(Number(e.target.value))}
                  className="w-full h-10 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
                >
                  <option value={0}>Use Preset Only (Smart Monochrome Auto-Enabled)</option>
                  <option value={250 * 1024}>Fit Under 250 KB (Strict Form Upload)</option>
                  <option value={500 * 1024}>Fit Under 500 KB (Portal Limit)</option>
                  <option value={1024 * 1024}>Fit Under 1 MB (Email / HR Portal)</option>
                  <option value={2 * 1024 * 1024}>Fit Under 2 MB (Multi-Page Pack)</option>
                </select>
              </div>
            </div>

            {compressStats && (
              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex items-center justify-between text-sm">
                <div>
                  <span className="text-slate-500">Original PDF: </span>
                  <strong className="font-mono tabular-nums">{formatBytes(compressStats.before)}</strong>
                </div>
                <div>
                  <span className="text-slate-500">Optimized: </span>
                  <strong className="font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                    {formatBytes(compressStats.after)}
                  </strong>
                </div>
                <div className="font-mono tabular-nums font-semibold text-blue-700 dark:text-blue-400">
                  {Math.max(0, Math.round((1 - compressStats.after / Math.max(1, compressStats.before)) * 100))}% smaller
                </div>
              </div>
            )}

            <button
              type="button"
              disabled={busy}
              onClick={() => void handleCompress()}
              className="min-h-[42px] inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-[#0B0B0D] dark:bg-[#E0531E] hover:bg-neutral-800 dark:hover:bg-[#C83E14] text-white text-sm font-semibold cursor-pointer"
            >
              <FileDown className="w-4 h-4" />
              {busy ? 'Compressing…' : 'Compress & Download PDF'}
            </button>
          </div>
        )}

        {/* IMAGES TO PDF */}
        {activeTool === 'img2pdf' && (
          <div className="space-y-4">
            <div>
              <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">Images to PDF (JPG / PNG)</h2>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                Select one or more photos or screenshots. NOVA SCAN detects document edges, enhances them, and saves a multi-page document ready for PDF export.
              </p>
            </div>
            <label className="block p-10 rounded-xl border-2 border-dashed border-slate-300 dark:border-slate-700 hover:border-blue-600 text-center cursor-pointer transition-colors">
              <Upload className="w-8 h-8 mx-auto text-slate-400" />
              <div className="mt-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                Choose JPG or PNG images
              </div>
              <div className="mt-1 text-xs text-slate-500">
                Multi-image selection supported · Preserves original resolution
              </div>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) {
                    onImportImagesAsDoc(e.target.files);
                    e.target.value = '';
                  }
                }}
              />
            </label>
          </div>
        )}

        {/* EXPORT TO IMAGES */}
        {activeTool === 'pdf2img' && (
          <div className="space-y-4">
            <div>
              <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">Export Document Pages to Images</h2>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                Save every enhanced page of a document as individual high-resolution JPG or PNG files.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <select
                value={imgExportDocId}
                onChange={(e) => setImgExportDocId(e.target.value)}
                aria-label="Document to export as images"
                className="h-10 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
              >
                {activeDocs.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title} ({d.pages.length}p)
                  </option>
                ))}
              </select>
              <select
                value={imgExportFormat}
                onChange={(e) => setImgExportFormat(e.target.value as 'image/jpeg' | 'image/png')}
                aria-label="Image format"
                className="h-10 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
              >
                <option value="image/jpeg">JPEG (.jpg)</option>
                <option value="image/png">PNG (.png)</option>
              </select>
            </div>
            <button
              type="button"
              onClick={handleExportImages}
              className="min-h-[42px] inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-[#0B0B0D] dark:bg-[#E0531E] hover:bg-neutral-800 dark:hover:bg-[#C83E14] text-white text-sm font-semibold cursor-pointer"
            >
              <FileImage className="w-4 h-4" />
              Download Page Images
            </button>
          </div>
        )}

        {/* SIGNATURE CREATOR */}
        {activeTool === 'sign' && (
          <div className="space-y-4">
            <div>
              <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">Digital Signature Creator</h2>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                Draw a transparent signature below, save it locally, and stamp it onto any page inside Document Editor &gt; Markup &amp; Sign.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <input
                type="text"
                value={sigName}
                onChange={(e) => setSigName(e.target.value)}
                aria-label="Signature label"
                placeholder="Signature name"
                className="h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs flex-1 min-w-[160px]"
              />
              <div className="flex items-center gap-1.5">
                {['#0F172A', '#1D4ED8', '#0F766E'].map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setSigInkColor(c)}
                    aria-label={`Ink color ${c}`}
                    style={{ backgroundColor: c }}
                    className={`w-7 h-7 rounded-full border-2 cursor-pointer ${
                      sigInkColor === c ? 'border-blue-500 scale-110' : 'border-white dark:border-slate-700'
                    }`}
                  />
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white overflow-hidden">
              <canvas
                ref={sigCanvasRef}
                width={640}
                height={200}
                onPointerDown={startSigDraw}
                onPointerMove={moveSigDraw}
                onPointerUp={() => setSigDrawing(false)}
                onPointerLeave={() => setSigDrawing(false)}
                className="w-full h-44 block cursor-crosshair touch-none"
              />
            </div>

            <div className="flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={clearSigPad}
                className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                Clear Pad
              </button>
              <button
                type="button"
                onClick={saveDrawnSignature}
                className="min-h-[40px] px-5 py-2 rounded-lg bg-[#0B0B0D] dark:bg-[#E0531E] hover:bg-neutral-800 dark:hover:bg-[#C83E14] text-white text-xs font-semibold cursor-pointer"
              >
                Save Reusable Signature
              </button>
            </div>

            {signatures.length > 0 && (
              <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-2">
                <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Saved Signatures ({signatures.length})
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {signatures.map((sig) => (
                    <div
                      key={sig.id}
                      className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-950/60"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {sig.name}
                        </div>
                        <img src={sig.dataUrl} alt={sig.name} className="h-10 mt-1 object-contain bg-white rounded px-2" />
                      </div>
                      <button
                        type="button"
                        onClick={() => onDeleteSignature(sig.id)}
                        aria-label={`Delete signature ${sig.name}`}
                        className="p-2 rounded-lg text-slate-400 hover:text-red-600 cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* DOCUMENT COMPARISON */}
        {activeTool === 'compare' && (
          <div className="space-y-4">
            <div>
              <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                Document Version Comparison {!canCompare && <Lock className="w-4 h-4 text-slate-400" />}
              </h2>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                Compare extracted text between two versions of a contract, invoice, or report to highlight every added or removed clause.
              </p>
            </div>

            {!canCompare ? (
              <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-sm text-slate-600 dark:text-slate-300">
                Document Comparison requires Nova Scan Pro. Switch plans in Profile to unlock.
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="compare-a" className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">
                      Original Version (A)
                    </label>
                    <select
                      id="compare-a"
                      value={compareIdA}
                      onChange={(e) => setCompareIdA(e.target.value)}
                      className="w-full h-10 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
                    >
                      {activeDocs.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.title}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="compare-b" className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">
                      Revised Version (B)
                    </label>
                    <select
                      id="compare-b"
                      value={compareIdB}
                      onChange={(e) => setCompareIdB(e.target.value)}
                      className="w-full h-10 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
                    >
                      {activeDocs.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.title}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="flex items-center gap-4 text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400">
                  <span className="text-emerald-700 dark:text-emerald-400">
                    +{diffResult.filter((l) => l.type === 'added').length} additions
                  </span>
                  <span className="text-red-700 dark:text-red-400">
                    -{diffResult.filter((l) => l.type === 'removed').length} removals
                  </span>
                  <span>
                    {diffResult.filter((l) => l.type === 'equal').length} unchanged lines
                  </span>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden font-mono text-xs divide-y divide-slate-100 dark:divide-slate-800 max-h-[380px] overflow-y-auto">
                  {diffResult.map((line, i) => (
                    <div
                      key={i}
                      className={`px-3 py-1.5 flex items-start gap-3 ${
                        line.type === 'added'
                          ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-200'
                          : line.type === 'removed'
                          ? 'bg-red-50 dark:bg-red-950/40 text-red-900 dark:text-red-200'
                          : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      <span className="w-4 shrink-0 font-bold select-none">
                        {line.type === 'added' ? '+' : line.type === 'removed' ? '−' : ' '}
                      </span>
                      <span className="whitespace-pre-wrap break-words flex-1">{line.text || ' '}</span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        {/* METADATA INSPECTOR */}
        {activeTool === 'metadata' && (
          <div className="space-y-4">
            <div>
              <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">PDF Metadata Inspector</h2>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                Inspect real PDF header metadata, page dimensions in points, creator software, and binary file size.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <select
                value={metaDocId}
                onChange={(e) => setMetaDocId(e.target.value)}
                aria-label="Select library document to inspect"
                className="h-10 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm flex-1 min-w-[200px]"
              >
                {activeDocs.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => void handleInspectLibraryDoc()}
                className="min-h-[40px] px-4 py-2 rounded-lg bg-[#0B0B0D] dark:bg-[#E0531E] hover:bg-neutral-800 dark:hover:bg-[#C83E14] text-white text-xs font-semibold cursor-pointer"
              >
                Inspect Document
              </button>
              <label className="min-h-[40px] px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                Upload .pdf
                <input
                  type="file"
                  accept="application/pdf"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleInspectUploadedPdf(f);
                  }}
                />
              </label>
            </div>

            {metaInfo && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                {[
                  ['Title', metaInfo.title],
                  ['Author', metaInfo.author],
                  ['Subject', metaInfo.subject],
                  ['Creator', metaInfo.creator],
                  ['Producer', metaInfo.producer],
                  ['Page Count', `${metaInfo.pageCount}`],
                  ['Binary Size', formatBytes(metaInfo.fileSizeBytes)],
                  [
                    'Page Dimensions (pt)',
                    metaInfo.pageSizes.map((p) => `P${p.page}: ${p.widthPt}×${p.heightPt}pt`).join(' · '),
                  ],
                ].map(([label, val]) => (
                  <div key={label} className="px-4 py-2.5 flex items-center justify-between gap-4">
                    <span className="text-xs text-slate-500 dark:text-slate-400">{label}</span>
                    <span className="text-xs font-mono tabular-nums text-slate-900 dark:text-slate-100 text-right">
                      {val}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
        {/* OPTICAL CAPTURE LAB: Multi-Receipt Auto-Split & Long-Receipt Panorama Stitcher */}
        {activeTool === 'optical_lab' && (
          <OpticalCaptureLabPanel
            onCreateDocumentFromPages={onCreateDocumentFromPages}
            onStatus={(msg) => {
              setErrorMsg(null);
              setStatusMessage(msg);
            }}
            onError={(msg) => {
              setStatusMessage(null);
              setErrorMsg(msg);
            }}
          />
        )}
        {/* UPGRADE STUDIO TOOLS: Word & Excel, ID Two-Side & Book Split, Expense Tracker */}
        {(activeTool === 'office' || activeTool === 'idbook' || activeTool === 'expenses') && (
          <UpgradeToolsPanel
            activeTool={activeTool}
            documents={documents}
            onImportImagesAsDoc={onImportImagesAsDoc}
            onStatus={(msg) => {
              setErrorMsg(null);
              setStatusMessage(msg);
            }}
            onError={(msg) => {
              setStatusMessage(null);
              setErrorMsg(msg);
            }}
          />
        )}
      </section>
    </div>
  );
};
