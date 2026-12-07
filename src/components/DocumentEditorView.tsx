import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowLeftRight,
  Bookmark,
  Check,
  Copy,
  Crop,
  Download,
  Eraser,
  FilePlus2,
  FileSpreadsheet,
  FileText,
  Highlighter,
  PenTool,
  Plus,
  RotateCcw,
  RotateCw,
  ScanText,
  Search,
  ShieldAlert,
  Sliders,
  Sparkles,
  Table2,
  Trash2,
  Type as TypeIcon,
  Wand2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  DEFAULT_ADJUSTMENTS,
  type DocumentRecord,
  type FilterPreset,
  type ImageAdjustments,
  type PageAnnotation,
  type QuadPoints,
  type ScanPage,
  type SignatureAsset,
  type UserSettings,
} from '../types/document';
import {
  FILTER_PRESETS,
  imageDataToGrayscale,
  loadImageElement,
  processPageNonDestructive,
} from '../vision/imageProcessor';
import {
  detectDocumentQuadFromGrayscale,
  IDENTITY_QUAD,
} from '../vision/perspective';
import {
  classifyDocument,
  extractEntities,
  extractLocalFormFields,
  extractLocalReceiptData,
  extractLocalTables,
  searchInPages,
  suggestSmartFilename,
  tableToCsv,
} from '../ocr/localIntelligence';
import { triggerFileDownload } from '../pdf/pdfEngine';
import { buildDocxFromDocument, buildXlsxFromDocument } from '../export/officeExporter';
import { runCloudOcrAndIntelligence } from '../services/aiService';
import { checkEntitlement } from '../entitlements/entitlementManager';
import { ExportPdfModal } from './ExportPdfModal';
import { RedactAndFillStage } from './RedactAndFillStage';

interface DocumentEditorViewProps {
  doc: DocumentRecord;
  settings: UserSettings;
  signatures: SignatureAsset[];
  onBack: () => void;
  onUpdateDocument: (updated: DocumentRecord) => void;
  onAddScanPage: (docId: string) => void;
  onIncrementUsage: (field: 'cloudOcrCallsThisMonth' | 'pdfsExportedThisMonth') => void;
  onRequestCloudConsent: () => Promise<boolean>;
}

type EditorMode = 'view' | 'crop' | 'cleanup' | 'redact' | 'annotate';
type InspectorTab = 'filters' | 'adjust' | 'ocr';

export const DocumentEditorView: React.FC<DocumentEditorViewProps> = ({
  doc,
  settings,
  signatures,
  onBack,
  onUpdateDocument,
  onAddScanPage,
  onIncrementUsage,
  onRequestCloudConsent,
}) => {
  const [activeIndex, setActiveIndex] = useState(0);
  const [editorMode, setEditorMode] = useState<EditorMode>('view');
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('filters');
  const [zoom, setZoom] = useState(1);
  const [titleDraft, setTitleDraft] = useState(doc.title);
  const [showExportModal, setShowExportModal] = useState(false);

  // Crop state (draggable 4 corners on original image)
  const [cropQuad, setCropQuad] = useState<QuadPoints>(doc.pages[0]?.quad ?? IDENTITY_QUAD);
  const [draggingCorner, setDraggingCorner] = useState<number | null>(null);
  const cropStageRef = useRef<HTMLDivElement>(null);

  // Clean-up blemish eraser canvas state
  const cleanupCanvasRef = useRef<HTMLCanvasElement>(null);
  const [brushSize, setBrushSize] = useState(24);
  const [isErasing, setIsErasing] = useState(false);

  // Annotation state
  const [annotationTool, setAnnotationTool] = useState<'text' | 'highlight' | 'note' | 'signature'>('text');
  const [annotationText, setAnnotationText] = useState('Approved');
  const [selectedSigId, setSelectedSigId] = useState<string>(signatures[0]?.id ?? '');

  // Processing & OCR feedback
  const [isProcessing, setIsProcessing] = useState(false);
  const [ocrLoading, setOcrLoading] = useState(false);
  const [ocrError, setOcrError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const activePage: ScanPage | undefined = doc.pages[activeIndex] ?? doc.pages[0];

  useEffect(() => {
    setTitleDraft(doc.title);
  }, [doc.id, doc.title]);

  useEffect(() => {
    if (activePage) {
      setCropQuad(activePage.quad);
    }
  }, [activePage?.id]);

  // Initialize Clean Up canvas whenever entering cleanup mode
  useEffect(() => {
    if (editorMode !== 'cleanup' || !activePage || !cleanupCanvasRef.current) return;
    let cancelled = false;
    void loadImageElement(activePage.processedDataUrl).then((img) => {
      if (cancelled || !cleanupCanvasRef.current) return;
      const c = cleanupCanvasRef.current;
      c.width = img.naturalWidth || img.width;
      c.height = img.naturalHeight || img.height;
      const ctx = c.getContext('2d');
      ctx?.drawImage(img, 0, 0, c.width, c.height);
    });
    return () => {
      cancelled = true;
    };
  }, [editorMode, activePage?.id, activePage?.processedDataUrl]);

  const showToast = (msg: string) => {
    setStatusNotice(msg);
    window.setTimeout(() => setStatusNotice((curr) => (curr === msg ? null : curr)), 2600);
  };

  const commitTitle = () => {
    const clean = titleDraft.trim();
    if (!clean || clean === doc.title) {
      setTitleDraft(doc.title);
      return;
    }
    onUpdateDocument({ ...doc, title: clean, updatedAt: Date.now() });
  };

  const estimateDocSize = (pages: ScanPage[]) =>
    pages.reduce((sum, p) => sum + Math.max(12_000, Math.round(((p.processedDataUrl.split(',')[1]?.length ?? 0) * 3) / 4)), 0);

  const reprocessPage = async (
    pageIdx: number,
    patch: Partial<Pick<ScanPage, 'quad' | 'rotation' | 'filter' | 'adjustments'>>
  ) => {
    const target = doc.pages[pageIdx];
    if (!target) return;
    setIsProcessing(true);
    try {
      const nextQuad = patch.quad ?? target.quad;
      const nextRot = patch.rotation ?? target.rotation;
      const nextFilter = patch.filter ?? target.filter;
      const nextAdj = patch.adjustments ?? target.adjustments;

      const processed = await processPageNonDestructive(target.originalDataUrl, {
        quad: nextQuad,
        rotation: nextRot,
        filter: nextFilter,
        adjustments: nextAdj,
      });

      const updatedPages = doc.pages.map((p, i) =>
        i === pageIdx
          ? {
              ...p,
              quad: nextQuad,
              rotation: nextRot,
              filter: nextFilter,
              adjustments: nextAdj,
              processedDataUrl: processed.dataUrl,
              width: processed.width,
              height: processed.height,
            }
          : p
      );

      onUpdateDocument({
        ...doc,
        pages: updatedPages,
        sizeBytes: estimateDocSize(updatedPages),
        updatedAt: Date.now(),
      });
    } finally {
      setIsProcessing(false);
    }
  };

  const applyFilterToAllPages = async (filter: FilterPreset, adjustments: ImageAdjustments) => {
    setIsProcessing(true);
    try {
      const updatedPages: ScanPage[] = [];
      for (const page of doc.pages) {
        const processed = await processPageNonDestructive(page.originalDataUrl, {
          quad: page.quad,
          rotation: page.rotation,
          filter,
          adjustments,
        });
        updatedPages.push({
          ...page,
          filter,
          adjustments: { ...adjustments },
          processedDataUrl: processed.dataUrl,
          width: processed.width,
          height: processed.height,
        });
      }
      onUpdateDocument({
        ...doc,
        pages: updatedPages,
        sizeBytes: estimateDocSize(updatedPages),
        updatedAt: Date.now(),
      });
      showToast(`Applied ${FILTER_PRESETS.find((f) => f.id === filter)?.label ?? filter} to all ${updatedPages.length} pages`);
    } finally {
      setIsProcessing(false);
    }
  };

  // Crop corner pointer handlers
  const handleCropPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingCorner === null || !cropStageRef.current) return;
    const rect = cropStageRef.current.getBoundingClientRect();
    const nx = Math.max(0.01, Math.min(0.99, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0.01, Math.min(0.99, (e.clientY - rect.top) / rect.height));
    setCropQuad((prev) => {
      const next = [...prev] as QuadPoints;
      next[draggingCorner] = { x: nx, y: ny };
      return next;
    });
  };

  const handleAutoDetectCrop = async () => {
    if (!activePage) return;
    const img = await loadImageElement(activePage.originalDataUrl);
    const c = document.createElement('canvas');
    const aw = 200;
    const ah = Math.max(100, Math.round((img.height / img.width) * aw));
    c.width = aw;
    c.height = ah;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    ctx.drawImage(img, 0, 0, aw, ah);
    const gray = imageDataToGrayscale(ctx.getImageData(0, 0, aw, ah).data, aw, ah);
    const det = detectDocumentQuadFromGrayscale(gray, aw, ah);
    setCropQuad(det.quad);
    showToast(`Detected document boundaries (${Math.round(det.confidence * 100)}% confidence)`);
  };

  // Cleanup brush painting (samples surrounding paper brightness and paints clean white/paper tone)
  const paintCleanupAt = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = cleanupCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * canvas.width;
    const y = ((e.clientY - rect.top) / rect.height) * canvas.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const scaledR = (brushSize / rect.width) * canvas.width;
    ctx.save();
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.arc(x, y, Math.max(4, scaledR), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };

  const commitCleanup = () => {
    const canvas = cleanupCanvasRef.current;
    if (!canvas || !activePage) return;
    const cleanedUrl = canvas.toDataURL('image/jpeg', 0.92);
    const updatedPages = doc.pages.map((p, i) =>
      i === activeIndex ? { ...p, processedDataUrl: cleanedUrl } : p
    );
    onUpdateDocument({
      ...doc,
      pages: updatedPages,
      sizeBytes: estimateDocSize(updatedPages),
      updatedAt: Date.now(),
    });
    setEditorMode('view');
    showToast('Saved page cleanup');
  };

  // Place annotation onto page
  const handleStageAnnotateClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (editorMode !== 'annotate' || !activePage) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0.02, Math.min(0.75, (e.clientX - rect.left) / rect.width));
    const y = Math.max(0.02, Math.min(0.88, (e.clientY - rect.top) / rect.height));

    let newAnn: PageAnnotation | null = null;
    if (annotationTool === 'text') {
      if (!annotationText.trim()) return;
      newAnn = {
        id: `ann-${Date.now()}`,
        type: 'text',
        x,
        y,
        width: 0.28,
        height: 0.05,
        text: annotationText.trim(),
        color: '#1D4ED8',
        fontSize: 14,
      };
    } else if (annotationTool === 'highlight') {
      newAnn = {
        id: `ann-${Date.now()}`,
        type: 'highlight',
        x,
        y,
        width: 0.34,
        height: 0.04,
        color: '#FACC15',
      };
    } else if (annotationTool === 'note') {
      newAnn = {
        id: `ann-${Date.now()}`,
        type: 'note',
        x,
        y,
        width: 0.3,
        height: 0.07,
        text: annotationText.trim() || 'Review note',
        color: '#92400E',
        fontSize: 11,
      };
    } else if (annotationTool === 'signature') {
      const sig = signatures.find((s) => s.id === selectedSigId) ?? signatures[0];
      if (!sig) {
        showToast('Create a signature in Tools > Signature Creator first.');
        return;
      }
      newAnn = {
        id: `ann-${Date.now()}`,
        type: 'signature',
        x,
        y,
        width: 0.26,
        height: 0.09,
        imageDataUrl: sig.dataUrl,
      };
    }

    if (!newAnn) return;
    const updatedPages = doc.pages.map((p, i) =>
      i === activeIndex ? { ...p, annotations: [...p.annotations, newAnn!] } : p
    );
    onUpdateDocument({ ...doc, pages: updatedPages, updatedAt: Date.now() });
    showToast(`Added ${annotationTool} to page ${activePage.pageNumber}`);
  };

  const removeAnnotation = (annId: string) => {
    const updatedPages = doc.pages.map((p, i) =>
      i === activeIndex ? { ...p, annotations: p.annotations.filter((a) => a.id !== annId) } : p
    );
    onUpdateDocument({ ...doc, pages: updatedPages, updatedAt: Date.now() });
  };

  // Page management operations
  const rotateCurrentPage = () => {
    if (!activePage) return;
    const nextRot = ((activePage.rotation + 90) % 360) as 0 | 90 | 180 | 270;
    void reprocessPage(activeIndex, { rotation: nextRot });
  };

  const movePage = (dir: -1 | 1) => {
    const target = activeIndex + dir;
    if (target < 0 || target >= doc.pages.length) return;
    const copy = [...doc.pages];
    [copy[activeIndex], copy[target]] = [copy[target], copy[activeIndex]];
    const renumbered = copy.map((p, i) => ({ ...p, pageNumber: i + 1 }));
    onUpdateDocument({ ...doc, pages: renumbered, updatedAt: Date.now() });
    setActiveIndex(target);
  };

  const duplicateCurrentPage = () => {
    if (!activePage) return;
    const clone: ScanPage = {
      ...activePage,
      id: `page-${Date.now()}-dup`,
      createdAt: Date.now(),
    };
    const copy = [...doc.pages];
    copy.splice(activeIndex + 1, 0, clone);
    const renumbered = copy.map((p, i) => ({ ...p, pageNumber: i + 1 }));
    onUpdateDocument({
      ...doc,
      pages: renumbered,
      sizeBytes: estimateDocSize(renumbered),
      updatedAt: Date.now(),
    });
    setActiveIndex(activeIndex + 1);
    showToast('Duplicated page');
  };

  const insertBlankPage = () => {
    const c = document.createElement('canvas');
    c.width = 820;
    c.height = 1080;
    const ctx = c.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, c.width, c.height);
    }
    const blankUrl = c.toDataURL('image/jpeg', 0.9);
    const blank: ScanPage = {
      id: `page-${Date.now()}-blank`,
      pageNumber: doc.pages.length + 1,
      originalDataUrl: blankUrl,
      processedDataUrl: blankUrl,
      width: 820,
      height: 1080,
      quad: IDENTITY_QUAD,
      rotation: 0,
      filter: 'original',
      adjustments: { ...DEFAULT_ADJUSTMENTS },
      ocrText: '',
      annotations: [],
      createdAt: Date.now(),
    };
    const copy = [...doc.pages];
    copy.splice(activeIndex + 1, 0, blank);
    const renumbered = copy.map((p, i) => ({ ...p, pageNumber: i + 1 }));
    onUpdateDocument({ ...doc, pages: renumbered, updatedAt: Date.now() });
    setActiveIndex(activeIndex + 1);
    showToast('Inserted blank page');
  };

  const deleteCurrentPage = () => {
    if (doc.pages.length <= 1) {
      showToast('A document must keep at least 1 page');
      return;
    }
    const filtered = doc.pages
      .filter((_, i) => i !== activeIndex)
      .map((p, i) => ({ ...p, pageNumber: i + 1 }));
    onUpdateDocument({
      ...doc,
      pages: filtered,
      sizeBytes: estimateDocSize(filtered),
      updatedAt: Date.now(),
    });
    setActiveIndex(Math.max(0, activeIndex - 1));
  };

  const toggleBookmark = () => {
    const updatedPages = doc.pages.map((p, i) =>
      i === activeIndex ? { ...p, bookmarked: !p.bookmarked } : p
    );
    onUpdateDocument({ ...doc, pages: updatedPages, updatedAt: Date.now() });
  };

  // Run Cloud AI OCR (with explicit consent & entitlement check)
  const handleRunCloudOcr = async () => {
    if (!activePage) return;
    if (settings.offlineOnlyMode) {
      setOcrError('Offline-Only Mode is active. Disable it in Profile to run Cloud AI OCR.');
      return;
    }
    const decision = checkEntitlement(settings.subscriptionTier, 'cloud_ocr', settings.usage);
    if (!decision.allowed) {
      setOcrError(decision.reason || 'Cloud OCR quota reached.');
      return;
    }

    if (!settings.cloudAiConsent) {
      const agreed = await onRequestCloudConsent();
      if (!agreed) return;
    }

    setOcrLoading(true);
    setOcrError(null);
    try {
      const res = await runCloudOcrAndIntelligence(activePage.processedDataUrl);
      const updatedPages = doc.pages.map((p, i) =>
        i === activeIndex ? { ...p, ocrText: res.extractedText || p.ocrText } : p
      );
      const combined = updatedPages.map((p) => p.ocrText).join('\n\n');
      const localEntities = extractEntities(combined);

      onUpdateDocument({
        ...doc,
        docType: res.docType || doc.docType,
        pages: updatedPages,
        intelligence: {
          language: res.language || 'English',
          summary: res.summary,
          keyPoints: res.keyPoints,
          suggestedFilename: res.suggestedFilename,
          entities: localEntities,
          receipt: res.receipt ?? extractLocalReceiptData(combined),
          tables: res.tables?.length ? res.tables : extractLocalTables(combined),
          formFields: res.formFields?.length ? res.formFields : extractLocalFormFields(combined),
          lastAnalyzedAt: Date.now(),
          analyzedBy: 'cloud-ai',
        },
        updatedAt: Date.now(),
      });
      onIncrementUsage('cloudOcrCallsThisMonth');
      showToast('Cloud OCR & document intelligence updated');
    } catch (err) {
      setOcrError(err instanceof Error ? err.message : 'Cloud OCR failed');
    } finally {
      setOcrLoading(false);
    }
  };

  // Update OCR text manually and refresh offline entities/classification
  const handleOcrTextChange = (text: string) => {
    const updatedPages = doc.pages.map((p, i) =>
      i === activeIndex ? { ...p, ocrText: text } : p
    );
    const combined = updatedPages.map((p) => p.ocrText).join('\n\n');
    const classified = classifyDocument(combined);
    onUpdateDocument({
      ...doc,
      docType: classified.type,
      pages: updatedPages,
      intelligence: {
        ...doc.intelligence,
        entities: extractEntities(combined),
        receipt: extractLocalReceiptData(combined),
        tables: extractLocalTables(combined),
        formFields: extractLocalFormFields(combined),
        suggestedFilename: suggestSmartFilename(combined, classified.type),
      },
      updatedAt: Date.now(),
    });
  };

  const copyValue = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1500);
    } catch {
      showToast('Copied text unavailable in headless clipboard');
    }
  };

  if (!activePage) return null;

  const searchMatches = searchInPages(doc.pages, searchQuery);
  const smartSuggestion =
    doc.intelligence.suggestedFilename ||
    suggestSmartFilename(doc.pages.map((p) => p.ocrText).join('\n'), doc.docType);

  return (
    <div className="flex flex-col h-screen bg-[#F4F4F6] dark:bg-[#0D0B0B]">
      {/* Editor Top Bar */}
      <header className="h-14 px-4 sm:px-6 border-b border-black/[0.06] dark:border-white/[0.08] bg-white dark:bg-[#171414] flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3 min-w-0 flex-1">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to documents"
            className="min-w-[40px] min-h-[40px] -ml-2 flex items-center justify-center rounded-xl text-neutral-600 dark:text-neutral-300 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] cursor-pointer"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <input
            type="text"
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={commitTitle}
            onKeyDown={(e) => e.key === 'Enter' && commitTitle()}
            aria-label="Document filename"
            className="min-w-0 flex-1 max-w-sm px-2 py-1 rounded-md text-sm sm:text-base font-semibold font-display text-neutral-950 dark:text-neutral-100 bg-transparent hover:bg-black/[0.04] dark:hover:bg-white/[0.06] focus:bg-white dark:focus:bg-[#1F1A1A] focus:outline-none focus:ring-2 focus:ring-[#C83E14] truncate"
          />
          <span className="hidden md:inline text-xs text-neutral-500 dark:text-neutral-400 whitespace-nowrap">
            {doc.docType} · Page {activePage.pageNumber}/{doc.pages.length}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={toggleBookmark}
            aria-label={activePage.bookmarked ? 'Remove page bookmark' : 'Bookmark page'}
            className={`min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl transition-colors cursor-pointer ${
              activePage.bookmarked
                ? 'text-[#C83E14] dark:text-[#F49342] bg-[#C83E14]/10 dark:bg-[#E0531E]/20'
                : 'text-neutral-500 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]'
            }`}
          >
            <Bookmark className={`w-4 h-4 ${activePage.bookmarked ? 'fill-current' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => {
              const bytes = buildDocxFromDocument(doc);
              triggerFileDownload(
                bytes,
                `${doc.title.replace(/\.pdf$/i, '')}.docx`,
                'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
              );
              showToast('Exported Word (.docx)');
            }}
            title="Export editable Word (.docx)"
            aria-label="Export Word DOCX"
            className="inline-flex min-h-[36px] items-center gap-1 px-2.5 sm:px-3 py-1.5 rounded-full border border-black/[0.08] dark:border-white/[0.1] text-[11px] sm:text-xs font-semibold text-neutral-800 dark:text-neutral-200 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] cursor-pointer"
          >
            <FileText className="w-3.5 h-3.5 text-[#C83E14]" />
            DOCX
          </button>
          <button
            type="button"
            onClick={() => {
              const bytes = buildXlsxFromDocument(doc);
              triggerFileDownload(
                bytes,
                `${doc.title.replace(/\.pdf$/i, '')}.xlsx`,
                'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
              );
              showToast('Exported Excel (.xlsx)');
            }}
            title="Export Excel (.xlsx)"
            aria-label="Export Excel XLSX"
            className="inline-flex min-h-[36px] items-center gap-1 px-2.5 sm:px-3 py-1.5 rounded-full border border-black/[0.08] dark:border-white/[0.1] text-[11px] sm:text-xs font-semibold text-neutral-800 dark:text-neutral-200 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-[#C83E14]" />
            XLSX
          </button>
          <button
            type="button"
            onClick={() => setShowExportModal(true)}
            className="min-h-[36px] sm:min-h-[40px] inline-flex items-center gap-1.5 px-3 sm:px-4 py-1.5 sm:py-2 rounded-full bg-[#0B0B0D] dark:bg-[#E0531E] hover:bg-neutral-800 dark:hover:bg-[#C83E14] text-white text-xs sm:text-sm font-semibold whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
            <span className="hidden sm:inline">Export </span>PDF
          </button>
        </div>
      </header>

      {/* Main 3-Pane Studio Workspace */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
        {/* Left Thumbnail Rail (Desktop) / Compact Bar (Mobile) */}
        <aside className="lg:w-40 border-b lg:border-b-0 lg:border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 flex lg:flex-col gap-2.5 overflow-x-auto lg:overflow-y-auto shrink-0">
          {doc.pages.map((pg, idx) => (
            <button
              key={pg.id}
              type="button"
              onClick={() => {
                setActiveIndex(idx);
                setEditorMode('view');
              }}
              aria-label={`Select page ${pg.pageNumber}`}
              className={`relative shrink-0 w-16 lg:w-full rounded-lg border-2 overflow-hidden transition-colors cursor-pointer ${
                idx === activeIndex
                  ? 'border-blue-600'
                  : 'border-slate-200 dark:border-slate-700 hover:border-slate-400'
              }`}
            >
              <div className="aspect-[3/4] bg-slate-100 dark:bg-slate-950">
                <img
                  src={pg.processedDataUrl}
                  alt={`Page ${pg.pageNumber}`}
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="px-1.5 py-0.5 bg-white dark:bg-slate-900 flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
                <span>{pg.pageNumber}</span>
                {pg.bookmarked && <Bookmark className="w-3 h-3 fill-blue-600 text-blue-600" />}
              </div>
            </button>
          ))}

          <button
            type="button"
            onClick={() => onAddScanPage(doc.id)}
            className="shrink-0 w-16 lg:w-full min-h-[56px] rounded-lg border border-dashed border-slate-300 dark:border-slate-700 text-slate-500 hover:text-blue-700 hover:border-blue-600 flex flex-col items-center justify-center gap-1 text-[11px] font-medium cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Add Page</span>
          </button>
        </aside>

        {/* Center Document Canvas & Mode Toolbar */}
        <section className="flex-1 min-w-0 flex flex-col bg-slate-100/80 dark:bg-slate-950 overflow-hidden">
          {/* Action Ribbon */}
          <div className="px-4 py-2 border-b border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/90 flex items-center justify-between gap-2 overflow-x-auto shrink-0">
            <div className="flex items-center gap-1">
              {(
                [
                  { id: 'view', label: 'Preview', icon: FileText },
                  { id: 'crop', label: 'Crop', icon: Crop },
                  { id: 'cleanup', label: 'Clean Up', icon: Eraser },
                  { id: 'redact', label: 'Redact & Fill', icon: ShieldAlert },
                  { id: 'annotate', label: 'Markup & Sign', icon: PenTool },
                ] as const
              ).map((m) => {
                const Icon = m.icon;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setEditorMode(m.id)}
                    className={`min-h-[36px] px-3 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                      editorMode === m.id
                        ? 'bg-[#0B0B0D] dark:bg-[#E0531E] text-white'
                        : 'text-neutral-600 dark:text-neutral-300 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {m.label}
                  </button>
                );
              })}
            </div>

            {/* Page Operations */}
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={rotateCurrentPage}
                aria-label="Rotate page 90 degrees"
                title="Rotate 90°"
                className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <RotateCw className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => movePage(-1)}
                disabled={activeIndex === 0}
                aria-label="Move page earlier"
                title="Move earlier"
                className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-35 cursor-pointer"
              >
                <ArrowLeftRight className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={duplicateCurrentPage}
                aria-label="Duplicate page"
                title="Duplicate page"
                className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <Copy className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={insertBlankPage}
                aria-label="Insert blank page"
                title="Insert blank page"
                className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <FilePlus2 className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={deleteCurrentPage}
                disabled={doc.pages.length <= 1}
                aria-label="Delete current page"
                title="Delete page"
                className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-slate-600 dark:text-slate-300 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/50 disabled:opacity-35 cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
              </button>
              <div className="h-4 w-px bg-slate-200 dark:bg-slate-700 mx-1" />
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.6, Number((z - 0.2).toFixed(1))))}
                aria-label="Zoom out"
                className="min-w-[32px] min-h-[32px] flex items-center justify-center rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <ZoomOut className="w-4 h-4" />
              </button>
              <span className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400 w-10 text-center">
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(2, Number((z + 0.2).toFixed(1))))}
                aria-label="Zoom in"
                className="min-w-[32px] min-h-[32px] flex items-center justify-center rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <ZoomIn className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Contextual Sub-Bar for Crop / Clean Up / Annotate */}
          {editorMode === 'crop' && (
            <div className="px-4 py-2 bg-blue-50/90 dark:bg-blue-950/50 border-b border-blue-200/70 dark:border-blue-900 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-blue-900 dark:text-blue-200 font-medium">
                Drag the 4 corner handles over the original scan to straighten perspective.
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleAutoDetectCrop()}
                  className="px-3 py-1.5 rounded-md bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 font-medium cursor-pointer"
                >
                  Auto Detect
                </button>
                <button
                  type="button"
                  onClick={() => setCropQuad(IDENTITY_QUAD)}
                  className="px-3 py-1.5 rounded-md bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 font-medium cursor-pointer"
                >
                  Full Frame
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await reprocessPage(activeIndex, { quad: cropQuad });
                    setEditorMode('view');
                    showToast('Applied perspective warp');
                  }}
                  className="px-3.5 py-1.5 rounded-md bg-blue-700 hover:bg-blue-800 text-white font-semibold cursor-pointer"
                >
                  Apply Crop
                </button>
              </div>
            </div>
          )}

          {editorMode === 'cleanup' && (
            <div className="px-4 py-2 bg-slate-900 text-white border-b border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-3">
                <span>Paint directly over stains, shadows, or marks to erase them cleanly.</span>
                <label className="inline-flex items-center gap-2">
                  <span>Brush</span>
                  <input
                    type="range"
                    min="8"
                    max="64"
                    value={brushSize}
                    onChange={(e) => setBrushSize(Number(e.target.value))}
                    className="w-24 accent-blue-500"
                  />
                  <span className="font-mono tabular-nums">{brushSize}px</span>
                </label>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEditorMode('view')}
                  className="px-3 py-1.5 rounded-md bg-slate-800 text-slate-200 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={commitCleanup}
                  className="px-3.5 py-1.5 rounded-md bg-blue-600 hover:bg-blue-500 text-white font-semibold cursor-pointer"
                >
                  Save Clean Up
                </button>
              </div>
            </div>
          )}

          {editorMode === 'annotate' && (
            <div className="px-4 py-2 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center gap-3 text-xs">
              <div className="flex items-center gap-1">
                {(
                  [
                    { id: 'text', label: 'Text', icon: TypeIcon },
                    { id: 'highlight', label: 'Highlight', icon: Highlighter },
                    { id: 'note', label: 'Note', icon: FileText },
                    { id: 'signature', label: 'Signature', icon: PenTool },
                  ] as const
                ).map((t) => {
                  const Icon = t.icon;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setAnnotationTool(t.id)}
                      className={`px-2.5 py-1.5 rounded-md inline-flex items-center gap-1 font-medium cursor-pointer ${
                        annotationTool === t.id
                          ? 'bg-blue-50 dark:bg-blue-950 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800'
                          : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      {t.label}
                    </button>
                  );
                })}
              </div>

              {(annotationTool === 'text' || annotationTool === 'note') && (
                <input
                  type="text"
                  value={annotationText}
                  onChange={(e) => setAnnotationText(e.target.value)}
                  placeholder="Text to stamp…"
                  aria-label="Annotation text"
                  className="h-8 px-2.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs w-44"
                />
              )}

              {annotationTool === 'signature' && (
                <select
                  value={selectedSigId}
                  onChange={(e) => setSelectedSigId(e.target.value)}
                  aria-label="Select saved signature"
                  className="h-8 px-2.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                >
                  {signatures.length === 0 ? (
                    <option value="">No signatures saved yet</option>
                  ) : (
                    signatures.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))
                  )}
                </select>
              )}

              <span className="text-slate-500 dark:text-slate-400">Click anywhere on the page to place.</span>
            </div>
          )}

          {/* Page Stage */}
          <div className="flex-1 overflow-auto p-6 flex items-start justify-center relative">
            {statusNotice && (
              <div className="fixed bottom-20 lg:bottom-6 left-1/2 -translate-x-1/2 z-30 px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium shadow-lg">
                {statusNotice}
              </div>
            )}

            {editorMode === 'crop' ? (
              <div
                ref={cropStageRef}
                onPointerMove={handleCropPointerMove}
                onPointerUp={() => setDraggingCorner(null)}
                onPointerLeave={() => setDraggingCorner(null)}
                className="relative max-w-full select-none touch-none shadow-lg bg-black"
                style={{ width: `${Math.round(520 * zoom)}px` }}
              >
                <img
                  src={activePage.originalDataUrl}
                  alt="Original scan for cropping"
                  draggable={false}
                  className="w-full h-auto block"
                />
                <svg
                  viewBox="0 0 100 100"
                  preserveAspectRatio="none"
                  className="absolute inset-0 w-full h-full pointer-events-none"
                >
                  <polygon
                    points={cropQuad.map((p) => `${p.x * 100},${p.y * 100}`).join(' ')}
                    fill="rgba(37, 99, 235, 0.16)"
                    stroke="#2563EB"
                    strokeWidth="0.6"
                  />
                </svg>
                {cropQuad.map((pt, idx) => (
                  <button
                    key={idx}
                    type="button"
                    aria-label={`Drag corner ${idx + 1}`}
                    onPointerDown={(e) => {
                      e.currentTarget.setPointerCapture(e.pointerId);
                      setDraggingCorner(idx);
                    }}
                    style={{
                      left: `${pt.x * 100}%`,
                      top: `${pt.y * 100}%`,
                    }}
                    className="absolute -translate-x-1/2 -translate-y-1/2 w-7 h-7 rounded-full bg-white border-2 border-blue-600 shadow-md cursor-grab active:cursor-grabbing flex items-center justify-center text-[10px] font-mono font-bold text-blue-700"
                  >
                    {idx + 1}
                  </button>
                ))}
              </div>
            ) : editorMode === 'cleanup' ? (
              <div className="shadow-lg border border-slate-200 dark:border-slate-800 bg-white">
                <canvas
                  ref={cleanupCanvasRef}
                  onPointerDown={(e) => {
                    setIsErasing(true);
                    paintCleanupAt(e);
                  }}
                  onPointerMove={(e) => isErasing && paintCleanupAt(e)}
                  onPointerUp={() => setIsErasing(false)}
                  onPointerLeave={() => setIsErasing(false)}
                  style={{ width: `${Math.round(520 * zoom)}px` }}
                  className="max-w-full h-auto block cursor-crosshair touch-none"
                />
              </div>
            ) : editorMode === 'redact' ? (
              <RedactAndFillStage
                page={activePage}
                onApplyBurnedPage={(burnedDataUrl, updatedOcrText, msg) => {
                  const updatedPages = doc.pages.map((p, i) =>
                    i === activeIndex
                      ? { ...p, processedDataUrl: burnedDataUrl, ocrText: updatedOcrText }
                      : p
                  );
                  onUpdateDocument({ ...doc, pages: updatedPages, updatedAt: Date.now() });
                  setEditorMode('view');
                  showToast(msg);
                }}
              />
            ) : (
              <div
                onClick={handleStageAnnotateClick}
                style={{ width: `${Math.round(520 * zoom)}px` }}
                className={`relative max-w-full shadow-lg border border-slate-200 dark:border-slate-800 bg-white ${
                  editorMode === 'annotate' ? 'cursor-crosshair' : ''
                }`}
              >
                <img
                  src={activePage.processedDataUrl}
                  alt={`${doc.title} page ${activePage.pageNumber}`}
                  className={`w-full h-auto block transition-opacity duration-150 ${
                    isProcessing ? 'opacity-50' : 'opacity-100'
                  }`}
                />

                {/* Render Live Annotations */}
                {activePage.annotations.map((ann) => (
                  <div
                    key={ann.id}
                    onClick={(e) => {
                      if (editorMode === 'annotate') {
                        e.stopPropagation();
                        removeAnnotation(ann.id);
                      }
                    }}
                    title={editorMode === 'annotate' ? 'Click to remove annotation' : undefined}
                    style={{
                      left: `${ann.x * 100}%`,
                      top: `${ann.y * 100}%`,
                      width: `${ann.width * 100}%`,
                      height: `${ann.height * 100}%`,
                    }}
                    className={`absolute ${
                      editorMode === 'annotate' ? 'hover:ring-2 hover:ring-red-500 cursor-pointer' : 'pointer-events-none'
                    }`}
                  >
                    {ann.type === 'highlight' && (
                      <div className="w-full h-full bg-yellow-300/45 rounded-xs" />
                    )}
                    {ann.type === 'text' && (
                      <div
                        className="font-semibold text-blue-700 leading-tight"
                        style={{ fontSize: `${Math.max(11, (ann.fontSize ?? 14) * zoom)}px` }}
                      >
                        {ann.text}
                      </div>
                    )}
                    {ann.type === 'note' && (
                      <div className="w-full h-full p-1.5 rounded bg-amber-100/95 border border-amber-400 text-[11px] font-medium text-amber-950 shadow-xs overflow-hidden">
                        {ann.text}
                      </div>
                    )}
                    {ann.type === 'signature' && ann.imageDataUrl && (
                      <img src={ann.imageDataUrl} alt="Signature" className="w-full h-full object-contain" />
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* Right Inspector Panel: Filters, Adjust, OCR & Intelligence */}
        <aside
          className={`lg:w-88 xl:w-96 border-t lg:border-t-0 lg:border-l border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex-col max-h-[40vh] lg:max-h-none shrink-0 ${
            editorMode === 'redact' || editorMode === 'crop' || editorMode === 'cleanup'
              ? 'hidden lg:flex'
              : 'flex'
          }`}
        >
          {/* Inspector Segmented Tabs */}
          <div className="p-3 border-b border-slate-200 dark:border-slate-800 shrink-0">
            <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
              {(
                [
                  { id: 'filters', label: 'Filters', icon: Wand2 },
                  { id: 'adjust', label: 'Adjust', icon: Sliders },
                  { id: 'ocr', label: 'OCR & Info', icon: ScanText },
                ] as const
              ).map((tab) => {
                const Icon = tab.icon;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setInspectorTab(tab.id)}
                    className={`min-h-[34px] px-2 py-1.5 rounded-md text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer ${
                      inspectorTab === tab.id
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {/* FILTERS TAB */}
            {inspectorTab === 'filters' && (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Scan Enhancement Filters (11)
                  </span>
                  {doc.pages.length > 1 && (
                    <button
                      type="button"
                      disabled={isProcessing}
                      onClick={() => void applyFilterToAllPages(activePage.filter, activePage.adjustments)}
                      className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      Apply to all pages
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2">
                  {FILTER_PRESETS.map((preset) => {
                    const active = activePage.filter === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        disabled={isProcessing}
                        onClick={() => void reprocessPage(activeIndex, { filter: preset.id })}
                        className={`text-left p-2.5 rounded-xl border transition-colors cursor-pointer ${
                          active
                            ? 'border-[#C83E14] bg-[#C83E14]/[0.07] dark:bg-[#E0531E]/20'
                            : 'border-black/[0.06] dark:border-white/[0.08] hover:border-black/15 dark:hover:border-white/20'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-xs font-semibold text-neutral-950 dark:text-neutral-100">
                            {preset.label}
                          </span>
                          {active && <Check className="w-3.5 h-3.5 text-[#C83E14] dark:text-[#F49342]" />}
                        </div>
                        <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 line-clamp-2">
                          {preset.description}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* MANUAL ADJUST TAB */}
            {inspectorTab === 'adjust' && (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Non-Destructive Adjustments
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      void reprocessPage(activeIndex, {
                        adjustments: { ...DEFAULT_ADJUSTMENTS },
                      })
                    }
                    className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Reset
                  </button>
                </div>

                {(
                  [
                    { key: 'brightness', label: 'Brightness', min: -80, max: 80 },
                    { key: 'contrast', label: 'Contrast', min: -80, max: 80 },
                    { key: 'saturation', label: 'Saturation', min: -100, max: 100 },
                    { key: 'sharpness', label: 'Sharpness', min: 0, max: 100 },
                    { key: 'threshold', label: 'B&W Threshold', min: 60, max: 220 },
                  ] as const
                ).map((slider) => (
                  <div key={slider.key} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <label htmlFor={`adj-${slider.key}`} className="text-slate-700 dark:text-slate-300 font-medium">
                        {slider.label}
                      </label>
                      <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                        {activePage.adjustments[slider.key]}
                      </span>
                    </div>
                    <input
                      id={`adj-${slider.key}`}
                      type="range"
                      min={slider.min}
                      max={slider.max}
                      value={activePage.adjustments[slider.key]}
                      onChange={(e) => {
                        const nextAdj = {
                          ...activePage.adjustments,
                          [slider.key]: Number(e.target.value),
                        };
                        void reprocessPage(activeIndex, { adjustments: nextAdj });
                      }}
                      className="w-full accent-blue-700"
                    />
                  </div>
                ))}

                <p className="text-xs text-slate-500 dark:text-slate-400 pt-2 border-t border-slate-100 dark:border-slate-800">
                  Original full-resolution capture is preserved so re-filtering never introduces cumulative compression loss.
                </p>
              </div>
            )}

            {/* OCR & DOCUMENT INTELLIGENCE TAB */}
            {inspectorTab === 'ocr' && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={ocrLoading}
                    onClick={() => void handleRunCloudOcr()}
                    className="flex-1 min-h-[38px] inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-full bg-[#0B0B0D] dark:bg-[#E0531E] hover:bg-neutral-800 dark:hover:bg-[#C83E14] disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    {ocrLoading ? 'Running OCR…' : 'Run AI OCR & Classify'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const allText = doc.pages.map((p) => `--- Page ${p.pageNumber} ---\n${p.ocrText}`).join('\n\n');
                      triggerFileDownload(allText, `${doc.title.replace(/\.pdf$/i, '')}.txt`, 'text/plain');
                    }}
                    className="min-h-[38px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    Export TXT
                  </button>
                </div>

                {ocrError && (
                  <div className="p-2.5 rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
                    {ocrError}
                  </div>
                )}

                {/* Smart Filename Suggestion */}
                {smartSuggestion && smartSuggestion !== doc.title && (
                  <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">Suggested filename</div>
                      <div className="text-xs font-mono font-medium text-slate-900 dark:text-slate-100 truncate">
                        {smartSuggestion}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setTitleDraft(smartSuggestion);
                        onUpdateDocument({ ...doc, title: smartSuggestion, updatedAt: Date.now() });
                        showToast('Renamed document');
                      }}
                      className="px-2.5 py-1 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-medium text-blue-700 dark:text-blue-400 shrink-0 cursor-pointer"
                    >
                      Apply
                    </button>
                  </div>
                )}

                {/* In-Document Search */}
                <div className="space-y-1.5">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search text across pages…"
                      aria-label="Search within document"
                      className="w-full h-9 pl-8 pr-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                    />
                  </div>
                  {searchQuery.trim() && (
                    <div className="text-xs text-slate-500 dark:text-slate-400 space-y-1">
                      <div className="font-mono tabular-nums">
                        {searchMatches.length} {searchMatches.length === 1 ? 'match' : 'matches'}
                      </div>
                      {searchMatches.slice(0, 4).map((m, i) => (
                        <button
                          key={i}
                          type="button"
                          onClick={() => setActiveIndex(m.pageNumber - 1)}
                          className="w-full text-left p-2 rounded-md bg-slate-50 dark:bg-slate-800 hover:bg-blue-50 dark:hover:bg-blue-950/50 text-[11px] text-slate-700 dark:text-slate-200 cursor-pointer"
                        >
                          <span className="font-mono font-semibold text-blue-700 dark:text-blue-400 mr-1.5">
                            P{m.pageNumber}
                          </span>
                          {m.snippet}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Extracted Text Box */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label htmlFor="ocr-text-editor" className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Page {activePage.pageNumber} Extracted Text
                    </label>
                    <button
                      type="button"
                      onClick={() => void copyValue('full-ocr', activePage.ocrText)}
                      className="text-xs text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      {copiedKey === 'full-ocr' ? 'Copied' : 'Copy text'}
                    </button>
                  </div>
                  <textarea
                    id="ocr-text-editor"
                    rows={7}
                    value={activePage.ocrText}
                    onChange={(e) => handleOcrTextChange(e.target.value)}
                    placeholder="Run AI OCR to extract text from this scan, or paste/edit text here…"
                    className="w-full p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-mono leading-relaxed text-slate-800 dark:text-slate-200"
                  />
                </div>

                {/* Detected Structured Entities */}
                {(doc.intelligence.entities.amounts.length > 0 ||
                  doc.intelligence.entities.dates.length > 0 ||
                  doc.intelligence.entities.emails.length > 0 ||
                  doc.intelligence.entities.phones.length > 0) && (
                  <div className="space-y-2 border-t border-slate-100 dark:border-slate-800 pt-3">
                    <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Detected Fields (Click to copy)
                    </div>
                    <div className="space-y-1.5 text-xs">
                      {doc.intelligence.entities.amounts.map((v) => (
                        <button
                          key={`amt-${v}`}
                          type="button"
                          onClick={() => void copyValue(`amt-${v}`, v)}
                          className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 text-left cursor-pointer"
                        >
                          <span className="text-slate-500">Amount</span>
                          <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                            {copiedKey === `amt-${v}` ? 'Copied' : v}
                          </span>
                        </button>
                      ))}
                      {doc.intelligence.entities.dates.map((v) => (
                        <button
                          key={`dt-${v}`}
                          type="button"
                          onClick={() => void copyValue(`dt-${v}`, v)}
                          className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 text-left cursor-pointer"
                        >
                          <span className="text-slate-500">Date</span>
                          <span className="font-mono text-slate-900 dark:text-slate-100">
                            {copiedKey === `dt-${v}` ? 'Copied' : v}
                          </span>
                        </button>
                      ))}
                      {doc.intelligence.entities.emails.map((v) => (
                        <button
                          key={`em-${v}`}
                          type="button"
                          onClick={() => void copyValue(`em-${v}`, v)}
                          className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 text-left cursor-pointer"
                        >
                          <span className="text-slate-500">Email</span>
                          <span className="font-mono text-blue-700 dark:text-blue-400 truncate max-w-[180px]">
                            {copiedKey === `em-${v}` ? 'Copied' : v}
                          </span>
                        </button>
                      ))}
                      {doc.intelligence.entities.phones.map((v) => (
                        <button
                          key={`ph-${v}`}
                          type="button"
                          onClick={() => void copyValue(`ph-${v}`, v)}
                          className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 text-left cursor-pointer"
                        >
                          <span className="text-slate-500">Phone</span>
                          <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                            {copiedKey === `ph-${v}` ? 'Copied' : v}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Extracted Tables with CSV Export */}
                {doc.intelligence.tables.length > 0 && (
                  <div className="space-y-2 border-t border-slate-100 dark:border-slate-800 pt-3">
                    {doc.intelligence.tables.map((tbl, idx) => (
                      <div key={idx} className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-semibold text-slate-700 dark:text-slate-300 inline-flex items-center gap-1">
                            <Table2 className="w-3.5 h-3.5" />
                            {tbl.title || `Table ${idx + 1}`}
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
                            className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                          >
                            Download CSV
                          </button>
                        </div>
                        <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
                          <table className="w-full text-[11px] text-left">
                            <thead className="bg-slate-50 dark:bg-slate-800">
                              <tr>
                                {tbl.headers.map((h, hi) => (
                                  <th key={hi} className="px-2 py-1.5 font-semibold text-slate-700 dark:text-slate-200">
                                    {h}
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
                              {tbl.rows.map((r, ri) => (
                                <tr key={ri}>
                                  {r.map((cell, ci) => (
                                    <td key={ci} className="px-2 py-1.5 text-slate-700 dark:text-slate-300">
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

                {/* Form Field Audit */}
                {doc.intelligence.formFields && doc.intelligence.formFields.length > 0 && (
                  <div className="space-y-1.5 border-t border-slate-100 dark:border-slate-800 pt-3">
                    <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Form Field Check
                    </div>
                    {doc.intelligence.formFields.slice(0, 8).map((ff, i) => (
                      <div key={i} className="flex items-center justify-between text-xs py-1">
                        <span className="text-slate-600 dark:text-slate-400 truncate max-w-[140px]">
                          {ff.label}
                        </span>
                        <span
                          className={`font-mono truncate max-w-[140px] ${
                            ff.filled ? 'text-slate-900 dark:text-slate-100' : 'text-amber-600 dark:text-amber-400'
                          }`}
                        >
                          {ff.filled ? ff.value : 'Empty'}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </aside>
      </div>

      {showExportModal && (
        <ExportPdfModal
          doc={doc}
          settings={settings}
          onClose={() => setShowExportModal(false)}
          onExported={() => onIncrementUsage('pdfsExportedThisMonth')}
        />
      )}
    </div>
  );
};
