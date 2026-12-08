import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowLeftRight,
  Bookmark,
  Check,
  Columns2,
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
  ShieldAlert,
  Sliders,
  Trash2,
  Type as TypeIcon,
  Wand2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  DEFAULT_ADJUSTMENTS,
  type DeblurPreset,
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
  buildCurvedQuadSvgPath,
  detectDocumentQuadFromGrayscale,
  getDefaultEdgeCurves,
  hasCurvedEdges,
  IDENTITY_QUAD,
} from '../vision/perspective';
import {
  classifyDocument,
  computeOcrQualityMetrics,
  extractEntities,
  extractLocalFormFields,
  extractLocalReceiptData,
  extractLocalTables,
  extractStructuredOcrBlocks,
  suggestSmartFilename,
} from '../ocr/localIntelligence';
import { triggerFileDownload } from '../pdf/pdfEngine';
import { buildDocxFromDocument, buildXlsxFromDocument } from '../export/officeExporter';
import { runCloudOcrAndIntelligence } from '../services/aiService';
import { checkEntitlement } from '../entitlements/entitlementManager';
import { ExportPdfModal } from './ExportPdfModal';
import { RedactAndFillStage } from './RedactAndFillStage';
import { OcrStudioPanel } from './OcrStudioPanel';
import { MagnifierLoupe } from './MagnifierLoupe';

interface DocumentEditorViewProps {
  doc: DocumentRecord;
  settings: UserSettings;
  signatures: SignatureAsset[];
  initialEditorMode?: EditorMode;
  onBack: () => void;
  onUpdateDocument: (updated: DocumentRecord) => void;
  onAddScanPage: (docId: string) => void;
  onIncrementUsage: (field: 'cloudOcrCallsThisMonth' | 'pdfsExportedThisMonth') => void;
  onRequestCloudConsent: () => Promise<boolean>;
}

export type EditorMode = 'view' | 'ocr_live' | 'crop' | 'cleanup' | 'redact' | 'annotate';
type InspectorTab = 'ocr' | 'filters' | 'adjust';

export const DocumentEditorView: React.FC<DocumentEditorViewProps> = ({
  doc,
  settings,
  signatures,
  initialEditorMode = 'view',
  onBack,
  onUpdateDocument,
  onAddScanPage,
  onIncrementUsage,
  onRequestCloudConsent,
}) => {
  const [activeIndex, setActiveIndex] = useState(0);
  const [editorMode, setEditorMode] = useState<EditorMode>(initialEditorMode);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('ocr');
  const [liveTextOverlayEnabled, setLiveTextOverlayEnabled] = useState(true);
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null);
  const [splitOcrWorkbench, setSplitOcrWorkbench] = useState(false);

  const [zoom, setZoom] = useState(1);
  const [titleDraft, setTitleDraft] = useState(doc.title);
  const [showExportModal, setShowExportModal] = useState(false);

  // Interactive Before / After comparison curtain state
  const [showBeforeAfter, setShowBeforeAfter] = useState(false);
  const [beforeAfterSplit, setBeforeAfterSplit] = useState(50); // 0..100%
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const previewStageRef = useRef<HTMLDivElement>(null);

  // Crop state (draggable 4 corners + 4 curved mid-edge handles on original image)
  const [cropQuad, setCropQuad] = useState<QuadPoints>(doc.pages[0]?.quad ?? IDENTITY_QUAD);
  const [cropEdgeCurves, setCropEdgeCurves] = useState<QuadPoints>(() =>
    doc.pages[0]?.edgeCurves ?? getDefaultEdgeCurves(doc.pages[0]?.quad ?? IDENTITY_QUAD)
  );
  const [activeCropHandle, setActiveCropHandle] = useState<{
    kind: 'corner' | 'edge';
    index: 0 | 1 | 2 | 3;
  } | null>(null);
  const cropStageRef = useRef<HTMLDivElement>(null);
  const cropImgRef = useRef<HTMLImageElement>(null);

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

  const activePage: ScanPage | undefined = doc.pages[activeIndex] ?? doc.pages[0];

  const activePageBlocks = useMemo(
    () => (activePage ? extractStructuredOcrBlocks(activePage.ocrText) : []),
    [activePage?.ocrText]
  );

  const activePageMetrics = useMemo(
    () => (activePage ? computeOcrQualityMetrics(activePage.ocrText, activePageBlocks) : null),
    [activePage?.ocrText, activePageBlocks]
  );

  useEffect(() => {
    setTitleDraft(doc.title);
  }, [doc.id, doc.title]);

  useEffect(() => {
    if (activePage) {
      setCropQuad(activePage.quad);
      setCropEdgeCurves(activePage.edgeCurves ?? getDefaultEdgeCurves(activePage.quad));
      setSelectedBlockId(null);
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
    pages.reduce(
      (sum, p) =>
        sum +
        Math.max(12_000, Math.round(((p.processedDataUrl.split(',')[1]?.length ?? 0) * 3) / 4)),
      0
    );

  const reprocessPage = async (
    pageIdx: number,
    patch: Partial<Pick<ScanPage, 'quad' | 'edgeCurves' | 'rotation' | 'filter' | 'adjustments'>>,
    tier: 'proxy' | 'full' = 'proxy'
  ) => {
    const target = doc.pages[pageIdx];
    if (!target) return;
    setIsProcessing(true);
    try {
      const nextQuad = patch.quad ?? target.quad;
      const nextEdgeCurves = patch.edgeCurves ?? target.edgeCurves;
      const nextRot = patch.rotation ?? target.rotation;
      const nextFilter = patch.filter ?? target.filter;
      const nextAdj = patch.adjustments ?? target.adjustments;

      const processed = await processPageNonDestructive(target.originalDataUrl, {
        quad: nextQuad,
        edgeCurves: nextEdgeCurves,
        rotation: nextRot,
        filter: nextFilter,
        adjustments: nextAdj,
        tier,
      });

      const updatedPages = doc.pages.map((p, i) =>
        i === pageIdx
          ? {
              ...p,
              quad: nextQuad,
              edgeCurves: nextEdgeCurves,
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
          edgeCurves: page.edgeCurves,
          rotation: page.rotation,
          filter,
          adjustments,
          tier: 'proxy',
        });
        updatedPages.push({
          ...page,
          filter,
          adjustments: { ...adjustments },
          processedDataUrl: processed.dataUrl,
          width: processed.width,
          height: processed.height,
        });
        await new Promise((r) => setTimeout(r, 0));
      }
      onUpdateDocument({
        ...doc,
        pages: updatedPages,
        sizeBytes: estimateDocSize(updatedPages),
        updatedAt: Date.now(),
      });
      showToast(
        `Applied ${FILTER_PRESETS.find((f) => f.id === filter)?.label ?? filter} to all ${updatedPages.length} pages`
      );
    } finally {
      setIsProcessing(false);
    }
  };

  // 8-Handle Crop pointer handlers (4 corners + 4 curved mid-edges)
  const handleCropPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activeCropHandle === null || !cropStageRef.current) return;
    const rect = cropStageRef.current.getBoundingClientRect();
    const nx = Math.max(0.01, Math.min(0.99, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0.01, Math.min(0.99, (e.clientY - rect.top) / rect.height));

    if (activeCropHandle.kind === 'corner') {
      const idx = activeCropHandle.index;
      setCropQuad((prevQuad) => {
        const oldCorner = prevQuad[idx];
        const nextQuad = [...prevQuad] as QuadPoints;
        nextQuad[idx] = { x: nx, y: ny };
        setCropEdgeCurves((prevCurves) => {
          const dx = (nx - oldCorner.x) * 0.5;
          const dy = (ny - oldCorner.y) * 0.5;
          const prevEdgeIdx = (idx + 3) % 4;
          const nextEdgeIdx = idx;
          return prevCurves.map((c, eIdx) => {
            if (eIdx === prevEdgeIdx || eIdx === nextEdgeIdx) {
              return {
                x: Math.max(0.01, Math.min(0.99, c.x + dx)),
                y: Math.max(0.01, Math.min(0.99, c.y + dy)),
              };
            }
            return c;
          }) as QuadPoints;
        });
        return nextQuad;
      });
    } else {
      const idx = activeCropHandle.index;
      setCropEdgeCurves((prev) => {
        const next = [...prev] as QuadPoints;
        next[idx] = { x: nx, y: ny };
        return next;
      });
    }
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
    setCropEdgeCurves(det.edgeCurves);
    showToast(`Detected 8-node boundaries (${Math.round(det.confidence * 100)}% confidence)`);
  };

  // Cleanup brush painting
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
      const extractedBlocks = extractStructuredOcrBlocks(res.extractedText || activePage.ocrText);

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
          blocks: extractedBlocks,
          ocrConfidence:
            typeof res.ocrConfidence === 'number'
              ? Math.min(99, Math.max(85, Math.round(res.ocrConfidence)))
              : 99,
          lastAnalyzedAt: Date.now(),
          analyzedBy: 'cloud-ai',
        },
        updatedAt: Date.now(),
      });
      onIncrementUsage('cloudOcrCallsThisMonth');
      showToast('HD Cloud Vision OCR & structured layout updated');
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
    const blocks = extractStructuredOcrBlocks(text);
    const metrics = computeOcrQualityMetrics(text, blocks);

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
        blocks,
        ocrConfidence: metrics.overallConfidence,
        suggestedFilename: suggestSmartFilename(combined, classified.type),
      },
      updatedAt: Date.now(),
    });
  };

  // Global keyboard shortcuts for fast desktop/studio review
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target as HTMLElement | null)?.isContentEditable) {
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setActiveIndex((idx) => Math.max(0, idx - 1));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setActiveIndex((idx) => Math.min(doc.pages.length - 1, idx + 1));
      } else if (e.key === 'b' || e.key === 'B') {
        e.preventDefault();
        setShowBeforeAfter((v) => !v);
        setEditorMode('view');
      } else if (e.key === 'c' || e.key === 'C') {
        e.preventDefault();
        setEditorMode((m) => (m === 'crop' ? 'view' : 'crop'));
      } else if (e.key === 'l' || e.key === 'L') {
        e.preventDefault();
        setEditorMode((m) => (m === 'ocr_live' ? 'view' : 'ocr_live'));
        setLiveTextOverlayEnabled(true);
        setInspectorTab('ocr');
      } else if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        rotateCurrentPage();
      } else if (e.key === 'Escape') {
        setShowBeforeAfter(false);
        setEditorMode('view');
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  // Before / After split curtain drag listener
  useEffect(() => {
    if (!isDraggingSplit) return;
    const handleMove = (e: PointerEvent) => {
      if (!previewStageRef.current) return;
      const rect = previewStageRef.current.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = Math.max(4, Math.min(96, ((e.clientX - rect.left) / rect.width) * 100));
      setBeforeAfterSplit(Math.round(pct));
    };
    const handleUp = () => setIsDraggingSplit(false);
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };
  }, [isDraggingSplit]);

  if (!activePage) return null;

  const showLiveTextBoxes =
    !showBeforeAfter &&
    (editorMode === 'ocr_live' || (editorMode === 'view' && liveTextOverlayEnabled)) &&
    activePageBlocks.length > 0;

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
          <span className="hidden md:inline text-xs text-neutral-500 dark:text-neutral-400 whitespace-nowrap font-mono tabular-nums">
            {doc.docType} · Page {activePage.pageNumber}/{doc.pages.length} ·{' '}
            {doc.intelligence.ocrConfidence ?? activePageMetrics?.overallConfidence ?? 96}% OCR
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              setSplitOcrWorkbench((v) => !v);
              setInspectorTab('ocr');
            }}
            title="Toggle side-by-side Scan + OCR Split Workbench"
            aria-pressed={splitOcrWorkbench}
            className={`hidden lg:inline-flex min-h-[36px] items-center gap-1.5 px-3 py-1.5 rounded-full border text-xs font-semibold transition-colors cursor-pointer ${
              splitOcrWorkbench
                ? 'border-[#C83E14] bg-[#C83E14]/10 text-[#C83E14] dark:text-[#F49342]'
                : 'border-black/[0.08] dark:border-white/[0.1] text-neutral-700 dark:text-neutral-200 hover:bg-black/[0.04]'
            }`}
          >
            <Columns2 className="w-3.5 h-3.5" />
            Split OCR View
          </button>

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
        <aside className="lg:w-36 border-b lg:border-b-0 lg:border-r border-black/[0.06] dark:border-white/[0.08] bg-white dark:bg-[#171414] p-2.5 flex lg:flex-col gap-2 overflow-x-auto lg:overflow-y-auto shrink-0">
          {doc.pages.map((pg, idx) => (
            <button
              key={pg.id}
              type="button"
              onClick={() => {
                setActiveIndex(idx);
                if (editorMode === 'crop' || editorMode === 'cleanup' || editorMode === 'redact') {
                  setEditorMode('view');
                }
              }}
              aria-label={`Select page ${pg.pageNumber}`}
              className={`relative shrink-0 w-16 lg:w-full rounded-lg border-2 overflow-hidden transition-colors cursor-pointer ${
                idx === activeIndex
                  ? 'border-[#C83E14]'
                  : 'border-black/[0.08] dark:border-white/[0.1] hover:border-neutral-400'
              }`}
            >
              <div className="aspect-[3/4] bg-neutral-100 dark:bg-neutral-950">
                <img
                  src={pg.processedDataUrl}
                  alt={`Page ${pg.pageNumber}`}
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="px-1.5 py-0.5 bg-white dark:bg-[#171414] flex items-center justify-between text-[11px] font-mono tabular-nums text-neutral-600 dark:text-neutral-300">
                <span>P{pg.pageNumber}</span>
                {pg.bookmarked && (
                  <Bookmark className="w-3 h-3 fill-[#C83E14] text-[#C83E14]" />
                )}
              </div>
            </button>
          ))}

          <button
            type="button"
            onClick={() => onAddScanPage(doc.id)}
            className="shrink-0 w-16 lg:w-full min-h-[52px] rounded-lg border border-dashed border-neutral-300 dark:border-neutral-700 text-neutral-500 hover:text-[#C83E14] hover:border-[#C83E14] flex flex-col items-center justify-center gap-1 text-[11px] font-medium cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Add Page</span>
          </button>
        </aside>

        {/* Center Document Canvas & Mode Toolbar */}
        <section className="flex-1 min-w-0 flex flex-col bg-[#EDEDF0] dark:bg-[#0D0B0B] overflow-hidden">
          {/* Action Ribbon */}
          <div className="px-3 py-2 border-b border-black/[0.06] dark:border-white/[0.08] bg-white/95 dark:bg-[#171414]/95 flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-1 overflow-x-auto">
              {(
                [
                  { id: 'view', label: 'Preview', icon: FileText },
                  { id: 'ocr_live', label: 'Live Text & OCR', icon: ScanText },
                  { id: 'crop', label: 'Crop', icon: Crop },
                  { id: 'cleanup', label: 'Clean Up', icon: Eraser },
                  { id: 'redact', label: 'Redact & Fill', icon: ShieldAlert },
                  { id: 'annotate', label: 'Markup', icon: PenTool },
                ] as const
              ).map((m) => {
                const Icon = m.icon;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      setEditorMode(m.id);
                      if (m.id === 'ocr_live') {
                        setLiveTextOverlayEnabled(true);
                        setInspectorTab('ocr');
                      }
                    }}
                    className={`min-h-[32px] px-2.5 py-1 rounded-full text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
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
                data-testid="toggle-before-after-btn"
                onClick={() => {
                  setShowBeforeAfter((v) => !v);
                  if (editorMode !== 'view') setEditorMode('view');
                }}
                aria-pressed={showBeforeAfter}
                title="Compare Before (Raw Photo) vs After (Dewarped & De-Blurred Scan) [Shortcut: B]"
                className={`min-h-[32px] px-2.5 py-1 rounded-md text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                  showBeforeAfter
                    ? 'bg-emerald-600 text-white'
                    : 'bg-neutral-100 dark:bg-white/[0.06] text-neutral-700 dark:text-neutral-200 hover:bg-neutral-200 dark:hover:bg-white/[0.12]'
                }`}
              >
                <Columns2 className="w-3.5 h-3.5" />
                Before / After
              </button>
              <div className="h-4 w-px bg-black/[0.08] dark:bg-white/[0.1] mx-1" />
              <button
                type="button"
                onClick={rotateCurrentPage}
                aria-label="Rotate page 90 degrees"
                title="Rotate 90° [Shortcut: R]"
                className="min-w-[34px] min-h-[34px] flex items-center justify-center rounded-lg text-neutral-600 dark:text-neutral-300 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] cursor-pointer"
              >
                <RotateCw className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => movePage(-1)}
                disabled={activeIndex === 0}
                aria-label="Move page earlier"
                title="Move earlier"
                className="min-w-[34px] min-h-[34px] flex items-center justify-center rounded-lg text-neutral-600 dark:text-neutral-300 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] disabled:opacity-35 cursor-pointer"
              >
                <ArrowLeftRight className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={duplicateCurrentPage}
                aria-label="Duplicate page"
                title="Duplicate page"
                className="min-w-[34px] min-h-[34px] flex items-center justify-center rounded-lg text-neutral-600 dark:text-neutral-300 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] cursor-pointer"
              >
                <Copy className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={insertBlankPage}
                aria-label="Insert blank page"
                title="Insert blank page"
                className="min-w-[34px] min-h-[34px] flex items-center justify-center rounded-lg text-neutral-600 dark:text-neutral-300 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] cursor-pointer"
              >
                <FilePlus2 className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={deleteCurrentPage}
                disabled={doc.pages.length <= 1}
                aria-label="Delete current page"
                title="Delete page"
                className="min-w-[34px] min-h-[34px] flex items-center justify-center rounded-lg text-neutral-600 dark:text-neutral-300 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/50 disabled:opacity-35 cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
              </button>
              <div className="h-4 w-px bg-black/[0.08] dark:bg-white/[0.1] mx-1" />
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.6, Number((z - 0.2).toFixed(1))))}
                aria-label="Zoom out"
                className="min-w-[30px] min-h-[30px] flex items-center justify-center rounded-lg text-neutral-600 dark:text-neutral-300 hover:bg-black/[0.05] cursor-pointer"
              >
                <ZoomOut className="w-4 h-4" />
              </button>
              <span className="text-xs font-mono tabular-nums text-neutral-600 dark:text-neutral-400 w-10 text-center">
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(2, Number((z + 0.2).toFixed(1))))}
                aria-label="Zoom in"
                className="min-w-[30px] min-h-[30px] flex items-center justify-center rounded-lg text-neutral-600 dark:text-neutral-300 hover:bg-black/[0.05] cursor-pointer"
              >
                <ZoomIn className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Contextual Sub-Bar for Live Text & OCR */}
          {editorMode === 'ocr_live' && (
            <div className="px-4 py-2 bg-[#141111] text-white border-b border-white/10 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2">
                <ScanText className="w-3.5 h-3.5 text-[#F49342]" />
                <span>
                  Interactive Live Text: Click any highlighted region on the scan to copy that line immediately.
                </span>
              </div>
              <div className="flex items-center gap-3 font-mono tabular-nums text-[11px] text-neutral-300">
                <span>{activePageBlocks.length} regions detected</span>
                <span aria-hidden="true">·</span>
                <span className="text-emerald-400">
                  {doc.intelligence.ocrConfidence ?? activePageMetrics?.overallConfidence ?? 96}% confidence
                </span>
              </div>
            </div>
          )}

          {/* Contextual Sub-Bar for 8-Node Curved Crop */}
          {editorMode === 'crop' && (
            <div className="px-4 py-2 bg-neutral-900 text-white border-b border-neutral-800 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-medium">
                Drag 4 corners or 4 mid-edge diamonds to unwrap curved pages with 16×16 Coons-Patch mesh dewarping.
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleAutoDetectCrop()}
                  className="px-3 py-1.5 rounded-md bg-neutral-800 border border-neutral-700 text-neutral-100 font-medium cursor-pointer"
                >
                  Auto Detect
                </button>
                <button
                  type="button"
                  onClick={() => setCropEdgeCurves(getDefaultEdgeCurves(cropQuad))}
                  className="px-3 py-1.5 rounded-md bg-neutral-800 border border-neutral-700 text-neutral-100 font-medium cursor-pointer"
                >
                  Straighten Curves
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCropQuad(IDENTITY_QUAD);
                    setCropEdgeCurves(getDefaultEdgeCurves(IDENTITY_QUAD));
                  }}
                  className="px-3 py-1.5 rounded-md bg-neutral-800 border border-neutral-700 text-neutral-100 font-medium cursor-pointer"
                >
                  Full Frame
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await reprocessPage(activeIndex, {
                      quad: cropQuad,
                      edgeCurves: cropEdgeCurves,
                    });
                    setEditorMode('view');
                    showToast(
                      hasCurvedEdges(cropQuad, cropEdgeCurves)
                        ? 'Applied 16×16 Coons-Patch curved mesh dewarp'
                        : 'Applied perspective warp'
                    );
                  }}
                  className="px-3.5 py-1.5 rounded-md bg-[#E0531E] hover:bg-[#C83E14] text-white font-semibold cursor-pointer"
                >
                  Apply Crop
                </button>
              </div>
            </div>
          )}

          {editorMode === 'cleanup' && (
            <div className="px-4 py-2 bg-neutral-900 text-white border-b border-neutral-800 flex flex-wrap items-center justify-between gap-3 text-xs">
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
                    className="w-24 accent-[#E0531E]"
                  />
                  <span className="font-mono tabular-nums">{brushSize}px</span>
                </label>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEditorMode('view')}
                  className="px-3 py-1.5 rounded-md bg-neutral-800 text-neutral-200 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={commitCleanup}
                  className="px-3.5 py-1.5 rounded-md bg-[#E0531E] hover:bg-[#C83E14] text-white font-semibold cursor-pointer"
                >
                  Save Clean Up
                </button>
              </div>
            </div>
          )}

          {editorMode === 'annotate' && (
            <div className="px-4 py-2 bg-white dark:bg-[#171414] border-b border-black/[0.06] dark:border-white/[0.08] flex flex-wrap items-center gap-3 text-xs">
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
                          ? 'bg-[#C83E14]/10 text-[#C83E14] dark:text-[#F49342] border border-[#C83E14]/30'
                          : 'text-neutral-600 dark:text-neutral-400 hover:bg-black/[0.04]'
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
                  className="h-8 px-2.5 rounded-md border border-black/10 dark:border-white/15 bg-white dark:bg-neutral-900 text-xs w-44"
                />
              )}

              {annotationTool === 'signature' && (
                <select
                  value={selectedSigId}
                  onChange={(e) => setSelectedSigId(e.target.value)}
                  aria-label="Select saved signature"
                  className="h-8 px-2.5 rounded-md border border-black/10 dark:border-white/15 bg-white dark:bg-neutral-900 text-xs"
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

              <span className="text-neutral-500 dark:text-neutral-400">
                Click anywhere on the page to place.
              </span>
            </div>
          )}

          {/* Page Stage */}
          <div className="flex-1 overflow-auto p-5 sm:p-6 flex items-start justify-center relative">
            {statusNotice && (
              <div className="fixed bottom-20 lg:bottom-6 left-1/2 -translate-x-1/2 z-30 px-4 py-2 rounded-lg bg-[#111114] text-white text-xs font-medium shadow-lg">
                {statusNotice}
              </div>
            )}

            {editorMode === 'crop' ? (
              <div
                ref={cropStageRef}
                onPointerMove={handleCropPointerMove}
                onPointerUp={() => setActiveCropHandle(null)}
                onPointerLeave={() => setActiveCropHandle(null)}
                className="relative max-w-full select-none touch-none shadow-lg bg-black"
                style={{ width: `${Math.round(520 * zoom)}px` }}
              >
                <img
                  ref={cropImgRef}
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
                  <path
                    d={buildCurvedQuadSvgPath(cropQuad, cropEdgeCurves, 100, 100)}
                    fill="rgba(16, 185, 129, 0.16)"
                    stroke="#10B981"
                    strokeWidth="0.7"
                    vectorEffect="non-scaling-stroke"
                  />
                </svg>

                {/* 4 Corner Handles */}
                {cropQuad.map((pt, idx) => (
                  <button
                    key={`crop-corner-${idx}`}
                    type="button"
                    aria-label={`Drag corner ${idx + 1}`}
                    onPointerDown={(e) => {
                      e.currentTarget.setPointerCapture(e.pointerId);
                      setActiveCropHandle({ kind: 'corner', index: idx as 0 | 1 | 2 | 3 });
                    }}
                    style={{
                      left: `${pt.x * 100}%`,
                      top: `${pt.y * 100}%`,
                    }}
                    className="absolute -translate-x-1/2 -translate-y-1/2 w-7 h-7 rounded-full bg-white border-2 border-emerald-600 shadow-md cursor-grab active:cursor-grabbing flex items-center justify-center text-[10px] font-mono font-bold text-emerald-700"
                  >
                    {idx + 1}
                  </button>
                ))}

                {/* 4 Curved Mid-Edge Handles */}
                {cropEdgeCurves.map((pt, idx) => (
                  <button
                    key={`crop-edge-${idx}`}
                    type="button"
                    aria-label={`Drag curved edge ${idx + 1}`}
                    onPointerDown={(e) => {
                      e.currentTarget.setPointerCapture(e.pointerId);
                      setActiveCropHandle({ kind: 'edge', index: idx as 0 | 1 | 2 | 3 });
                    }}
                    style={{
                      left: `${pt.x * 100}%`,
                      top: `${pt.y * 100}%`,
                    }}
                    className="absolute -translate-x-1/2 -translate-y-1/2 w-4 h-4 rotate-45 rounded-[3px] bg-emerald-400 border-2 border-white shadow-md cursor-grab active:cursor-grabbing"
                  />
                ))}

                {/* 2.5x Zoomed Magnifier Loupe in Editor Crop Mode */}
                {activeCropHandle && (
                  <MagnifierLoupe
                    point={
                      activeCropHandle.kind === 'corner'
                        ? cropQuad[activeCropHandle.index]
                        : cropEdgeCurves[activeCropHandle.index]
                    }
                    label={
                      activeCropHandle.kind === 'corner'
                        ? `Corner ${activeCropHandle.index + 1}`
                        : `Curve ${activeCropHandle.index + 1}`
                    }
                    sourceElement={cropImgRef.current}
                    sourceDataUrl={activePage.originalDataUrl}
                    accent="emerald"
                    zoom={2.5}
                  />
                )}
              </div>
            ) : editorMode === 'cleanup' ? (
              <div className="shadow-lg border border-black/10 dark:border-white/10 bg-white">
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
                ref={previewStageRef}
                onClick={handleStageAnnotateClick}
                style={{ width: `${Math.round(540 * zoom)}px` }}
                className={`relative max-w-full shadow-lg border border-black/[0.08] dark:border-white/[0.1] bg-white select-none ${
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

                {/* Interactive Before / After Split Comparison Curtain */}
                {showBeforeAfter && (
                  <div
                    data-testid="before-after-comparison-overlay"
                    className="absolute inset-0 overflow-hidden"
                  >
                    <img
                      src={activePage.originalDataUrl}
                      alt="Original raw capture before restoration"
                      style={{
                        clipPath: `inset(0 ${100 - beforeAfterSplit}% 0 0)`,
                      }}
                      className="absolute inset-0 w-full h-full object-cover"
                    />
                    <div className="absolute top-3 left-3 px-2 py-0.5 rounded bg-black/80 text-[10px] font-mono font-bold text-amber-300 uppercase tracking-wider">
                      Before · Raw Capture
                    </div>
                    <div className="absolute top-3 right-3 px-2 py-0.5 rounded bg-emerald-950/90 border border-emerald-500/40 text-[10px] font-mono font-bold text-emerald-300 uppercase tracking-wider">
                      After · 6-Stage Restored
                    </div>
                    {/* Draggable Vertical Curtain Divider */}
                    <div
                      data-testid="before-after-slider-handle"
                      onPointerDown={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setIsDraggingSplit(true);
                      }}
                      style={{ left: `${beforeAfterSplit}%` }}
                      className="absolute inset-y-0 -translate-x-1/2 w-8 cursor-ew-resize flex items-center justify-center group"
                    >
                      <div className="h-full w-0.5 bg-emerald-400 shadow-[0_0_8px_rgba(16,185,129,0.9)]" />
                      <div className="absolute top-1/2 -translate-y-1/2 w-7 h-7 rounded-full bg-emerald-500 border-2 border-white shadow-lg flex items-center justify-center text-white">
                        <ArrowLeftRight className="w-3.5 h-3.5" />
                      </div>
                    </div>
                  </div>
                )}

                {/* Interactive Live Text Bounding Box Overlay directly on the scanned document */}
                {showLiveTextBoxes && (
                  <div
                    data-testid="live-text-canvas-overlay"
                    className="absolute inset-0 pointer-events-none"
                  >
                    {activePageBlocks.map((blk) => {
                      const isSelected = selectedBlockId === blk.id;
                      return (
                        <button
                          key={blk.id}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedBlockId(blk.id);
                            setInspectorTab('ocr');
                            void navigator.clipboard
                              ?.writeText(blk.value ?? blk.text)
                              .catch(() => undefined);
                            showToast(`Copied L${blk.lineNumber}: "${(blk.value ?? blk.text).slice(0, 42)}"`);
                          }}
                          onMouseEnter={() => setSelectedBlockId(blk.id)}
                          title={`Click to copy (${Math.round(blk.confidence * 100)}% OCR): ${blk.text}`}
                          aria-label={`Live Text block line ${blk.lineNumber}: ${blk.text}`}
                          style={{
                            left: `${blk.bbox.x * 100}%`,
                            top: `${blk.bbox.y * 100}%`,
                            width: `${blk.bbox.width * 100}%`,
                            height: `${blk.bbox.height * 100}%`,
                          }}
                          className={`pointer-events-auto absolute rounded-[3px] transition-all cursor-pointer text-left ${
                            isSelected
                              ? 'bg-[#E0531E]/22 ring-1.5 ring-[#C83E14] z-10'
                              : editorMode === 'ocr_live'
                              ? 'bg-[#E0531E]/[0.09] hover:bg-[#E0531E]/20 ring-1 ring-[#C83E14]/45'
                              : 'bg-transparent hover:bg-[#E0531E]/15 hover:ring-1 hover:ring-[#C83E14]/60'
                          }`}
                        />
                      );
                    })}
                  </div>
                )}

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
                      editorMode === 'annotate'
                        ? 'hover:ring-2 hover:ring-red-500 cursor-pointer'
                        : 'pointer-events-none'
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
                      <img
                        src={ann.imageDataUrl}
                        alt="Signature"
                        className="w-full h-full object-contain"
                      />
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* Right Inspector Panel: OCR Studio (Primary), Filters, and Manual Adjustments */}
        <aside
          className={`${
            splitOcrWorkbench || editorMode === 'ocr_live'
              ? 'lg:w-[460px] xl:w-[520px]'
              : 'lg:w-96 xl:w-[420px]'
          } border-t lg:border-t-0 lg:border-l border-black/[0.06] dark:border-white/[0.08] bg-white dark:bg-[#141111] flex-col max-h-[46vh] lg:max-h-none shrink-0 transition-all ${
            editorMode === 'redact' || editorMode === 'crop' || editorMode === 'cleanup'
              ? 'hidden lg:flex'
              : 'flex'
          }`}
        >
          {/* Inspector Segmented Tabs — OCR Studio is #1 first-class primary tab */}
          <div className="p-2.5 border-b border-black/[0.06] dark:border-white/[0.08] shrink-0">
            <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-neutral-100 dark:bg-white/[0.06]">
              {(
                [
                  { id: 'ocr', label: 'OCR & Info', icon: ScanText },
                  { id: 'filters', label: 'Filters', icon: Wand2 },
                  { id: 'adjust', label: 'Adjust', icon: Sliders },
                ] as const
              ).map((tab) => {
                const Icon = tab.icon;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setInspectorTab(tab.id)}
                    className={`min-h-[34px] px-2 py-1.5 rounded-md text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer ${
                      inspectorTab === tab.id
                        ? 'bg-white dark:bg-[#1F1A1A] text-neutral-950 dark:text-white shadow-xs'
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

          {/* OCR STUDIO WORKBENCH TAB */}
          {inspectorTab === 'ocr' ? (
            <div className="flex-1 min-h-0 overflow-hidden">
              <OcrStudioPanel
                doc={doc}
                activePage={activePage}
                activeIndex={activeIndex}
                ocrLoading={ocrLoading}
                ocrError={ocrError}
                liveTextOverlayEnabled={liveTextOverlayEnabled}
                selectedBlockId={selectedBlockId}
                onToggleLiveTextOverlay={() => setLiveTextOverlayEnabled((v) => !v)}
                onSelectBlock={(id) => setSelectedBlockId(id)}
                onRunCloudOcr={() => void handleRunCloudOcr()}
                onOcrTextChange={handleOcrTextChange}
                onSelectPageIndex={(idx) => setActiveIndex(idx)}
                onApplySuggestedFilename={(suggested) => {
                  setTitleDraft(suggested);
                  onUpdateDocument({ ...doc, title: suggested, updatedAt: Date.now() });
                  showToast('Renamed document');
                }}
                onShowToast={showToast}
              />
            </div>
          ) : (
            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              {/* FILTERS TAB */}
              {inspectorTab === 'filters' && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-neutral-700 dark:text-neutral-300">
                      Scan Enhancement Filters (11)
                    </span>
                    {doc.pages.length > 1 && (
                      <button
                        type="button"
                        disabled={isProcessing}
                        onClick={() =>
                          void applyFilterToAllPages(activePage.filter, activePage.adjustments)
                        }
                        className="text-xs font-semibold text-[#C83E14] dark:text-[#F49342] hover:underline cursor-pointer"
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
                            {active && (
                              <Check className="w-3.5 h-3.5 text-[#C83E14] dark:text-[#F49342]" />
                            )}
                          </div>
                          <p className="mt-0.5 text-[11px] text-neutral-500 dark:text-neutral-400 line-clamp-2">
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
                    <span className="text-xs font-semibold text-neutral-700 dark:text-neutral-300">
                      Non-Destructive Adjustments
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        void reprocessPage(activeIndex, {
                          adjustments: { ...DEFAULT_ADJUSTMENTS },
                        })
                      }
                      className="inline-flex items-center gap-1 text-xs text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100 cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      Reset
                    </button>
                  </div>

                  {/* 3-Stage Extreme De-Blur & Ink Restoration Engine */}
                  <div className="p-3 rounded-xl border border-[#C83E14]/25 bg-[#C83E14]/[0.05] dark:bg-[#E0531E]/10 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                        3-Stage De-Blur & Ink Restoration
                      </span>
                      <span className="font-mono text-[11px] font-bold text-[#C83E14] dark:text-[#F49342]">
                        {activePage.adjustments.deblurStrength ?? 25}%
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-1.5">
                      {(
                        [
                          { id: 'standard', label: 'Standard Crisp', strength: 25, sharpness: 18 },
                          { id: 'hd_deblur', label: 'HD De-Blur', strength: 65, sharpness: 45 },
                          { id: 'ultra_ink', label: 'Ultra Ink', strength: 95, sharpness: 75 },
                        ] as { id: DeblurPreset; label: string; strength: number; sharpness: number }[]
                      ).map((preset) => {
                        const isSelected =
                          (activePage.adjustments.deblurPreset ?? 'standard') === preset.id ||
                          (activePage.adjustments.deblurStrength ?? 25) === preset.strength;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            data-testid={`deblur-preset-${preset.id}`}
                            disabled={isProcessing}
                            onClick={() => {
                              const nextAdj: ImageAdjustments = {
                                ...activePage.adjustments,
                                deblurPreset: preset.id,
                                deblurStrength: preset.strength,
                                sharpness: preset.sharpness,
                              };
                              void reprocessPage(activeIndex, { adjustments: nextAdj });
                              showToast(`Applied ${preset.label} (${preset.strength}% restoration)`);
                            }}
                            className={`px-2 py-1.5 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                              isSelected
                                ? 'bg-[#C83E14] text-white border-[#C83E14]'
                                : 'bg-white dark:bg-[#1F1A1A] text-neutral-700 dark:text-neutral-200 border-black/[0.08] dark:border-white/[0.1] hover:border-[#C83E14]'
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>

                    <div className="space-y-1">
                      <label
                        htmlFor="adj-deblurStrength"
                        className="block text-[11px] text-neutral-600 dark:text-neutral-400"
                      >
                        De-Blur & Crispness Intensity (0–100)
                      </label>
                      <input
                        id="adj-deblurStrength"
                        type="range"
                        min={0}
                        max={100}
                        value={activePage.adjustments.deblurStrength ?? 25}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          const nextAdj: ImageAdjustments = {
                            ...activePage.adjustments,
                            deblurStrength: val,
                            deblurPreset:
                              val >= 85 ? 'ultra_ink' : val >= 50 ? 'hd_deblur' : 'standard',
                          };
                          void reprocessPage(activeIndex, { adjustments: nextAdj });
                        }}
                        className="w-full accent-[#C83E14]"
                      />
                    </div>
                    <p className="text-[10px] text-neutral-500 dark:text-neutral-400 leading-relaxed">
                      Combines 35×35 Illumination Division, Dual-Scale Wiener Deconvolution (noise-gated τ=7), and Morphological Shock-Filter Ink Contraction.
                    </p>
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
                        <label
                          htmlFor={`adj-${slider.key}`}
                          className="text-neutral-700 dark:text-neutral-300 font-medium"
                        >
                          {slider.label}
                        </label>
                        <span className="font-mono tabular-nums text-neutral-500 dark:text-neutral-400">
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
                        className="w-full accent-[#C83E14]"
                      />
                    </div>
                  ))}

                  <p className="text-xs text-neutral-500 dark:text-neutral-400 pt-2 border-t border-black/[0.06] dark:border-white/[0.08]">
                    Original full-resolution capture is preserved so re-filtering never introduces cumulative compression loss.
                  </p>
                </div>
              )}
            </div>
          )}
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
