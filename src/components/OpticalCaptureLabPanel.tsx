import React, { useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Layers,
  Receipt,
  RefreshCw,
  RotateCcw,
  Scissors,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  DEFAULT_ADJUSTMENTS,
  type FilterPreset,
  type ScanPage,
} from '../types/document';
import { FULL_FRAME_QUAD, getDefaultEdgeCurves, IDENTITY_QUAD } from '../vision/perspective';
import { processPageNonDestructive } from '../vision/imageProcessor';
import {
  detectReceiptsInDataUrl,
  extractSplitReceiptPages,
  renderMultiReceiptTableDemoDataUrl,
  type DetectedReceiptRegion,
} from '../vision/multiReceiptSplit';
import {
  renderLongReceiptDemoFrames,
  stitchReceiptDataUrls,
  type VerticalSeamMatch,
} from '../vision/receiptStitcher';
import { capImageDataUrlToArchivalDpi } from '../storage/documentDb';

interface OpticalCaptureLabPanelProps {
  onCreateDocumentFromPages: (pages: ScanPage[], titleHint: string, openInEditor: boolean) => void;
  onStatus: (msg: string) => void;
  onError: (msg: string) => void;
}

type LabMode = 'multi_receipt' | 'long_receipt';

interface SplitPreviewItem {
  id: string;
  regionId: string;
  dataUrl: string;
  width: number;
  height: number;
  confidence: number;
}

export const OpticalCaptureLabPanel: React.FC<OpticalCaptureLabPanelProps> = ({
  onCreateDocumentFromPages,
  onStatus,
  onError,
}) => {
  const [labMode, setLabMode] = useState<LabMode>('multi_receipt');

  // Multi-Receipt Auto-Split state
  const [multiSourceUrl, setMultiSourceUrl] = useState<string | null>(null);
  const [detectedRegions, setDetectedRegions] = useState<DetectedReceiptRegion[]>([]);
  const [excludedRegionIds, setExcludedRegionIds] = useState<Set<string>>(() => new Set());
  const [splitPreviews, setSplitPreviews] = useState<SplitPreviewItem[]>([]);
  const [multiFilter, setMultiFilter] = useState<FilterPreset>('thermal_receipt');
  const [multiBusy, setMultiBusy] = useState(false);

  // Long-Receipt Panorama Stitcher state
  const [stitchFrames, setStitchFrames] = useState<string[]>([]);
  const [autoSeamOverlaps, setAutoSeamOverlaps] = useState<number[]>([]);
  const [manualOverlapOverrides, setManualOverlapOverrides] = useState<Record<number, number>>({});
  const [stitchedResult, setStitchedResult] = useState<{
    rawDataUrl: string;
    enhancedDataUrl: string;
    width: number;
    height: number;
    seams: VerticalSeamMatch[];
  } | null>(null);
  const [stitchFilter, setStitchFilter] = useState<FilterPreset>('thermal_receipt');
  const [stitchBusy, setStitchBusy] = useState(false);

  const readFileAsDataUrl = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });

  // --- MULTI-RECEIPT AUTO-SPLIT ---
  const runMultiReceiptDetection = async (sourceDataUrl: string, filter: FilterPreset) => {
    setMultiBusy(true);
    setMultiSourceUrl(sourceDataUrl);
    setExcludedRegionIds(new Set());
    try {
      const regions = await detectReceiptsInDataUrl(sourceDataUrl);
      setDetectedRegions(regions);
      if (regions.length === 0) {
        setSplitPreviews([]);
        onError('No separate receipts detected. Lay receipts flat on a darker contrasting desk.');
        return;
      }
      const extracted = await extractSplitReceiptPages(sourceDataUrl, regions, filter);
      setSplitPreviews(
        extracted.map((ex, idx) => ({
          id: `split-prev-${idx}`,
          regionId: regions[idx]?.id ?? `receipt-region-${idx + 1}`,
          dataUrl: ex.processedDataUrl,
          width: ex.width,
          height: ex.height,
          confidence: regions[idx]?.confidence ?? 0.9,
        }))
      );
      onStatus(
        `Detected and auto-cropped ${extracted.length} individual receipt${extracted.length === 1 ? '' : 's'} from 1 photo.`
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Multi-receipt detection failed.');
    } finally {
      setMultiBusy(false);
    }
  };

  const handleLoadMultiReceiptDemo = () => {
    const demoUrl = renderMultiReceiptTableDemoDataUrl();
    void runMultiReceiptDetection(demoUrl, multiFilter);
  };

  const handleUploadMultiReceiptPhoto = async (file: File) => {
    try {
      const raw = await readFileAsDataUrl(file);
      const capped = await capImageDataUrlToArchivalDpi(raw);
      await runMultiReceiptDetection(capped.dataUrl, multiFilter);
    } catch {
      onError('Could not read the uploaded photo.');
    }
  };

  const handleChangeMultiFilter = async (nextFilter: FilterPreset) => {
    setMultiFilter(nextFilter);
    if (!multiSourceUrl || detectedRegions.length === 0) return;
    setMultiBusy(true);
    try {
      const extracted = await extractSplitReceiptPages(multiSourceUrl, detectedRegions, nextFilter);
      setSplitPreviews(
        extracted.map((ex, idx) => ({
          id: `split-prev-${idx}`,
          regionId: detectedRegions[idx]?.id ?? `receipt-region-${idx + 1}`,
          dataUrl: ex.processedDataUrl,
          width: ex.width,
          height: ex.height,
          confidence: detectedRegions[idx]?.confidence ?? 0.9,
        }))
      );
    } finally {
      setMultiBusy(false);
    }
  };

  const toggleRegionExcluded = (regionId: string) => {
    setExcludedRegionIds((prev) => {
      const next = new Set(prev);
      if (next.has(regionId)) next.delete(regionId);
      else next.add(regionId);
      return next;
    });
  };

  const activeSplitItems = splitPreviews.filter((item) => !excludedRegionIds.has(item.regionId));

  const handleSaveSplitReceipts = (mode: 'single_doc' | 'separate_docs') => {
    if (!multiSourceUrl || activeSplitItems.length === 0) return;
    const now = Date.now();
    const pages: ScanPage[] = activeSplitItems.map((item, idx) => {
      const reg = detectedRegions.find((r) => r.id === item.regionId);
      const quad = reg?.quad ?? FULL_FRAME_QUAD;
      return {
        id: `page-${now}-mr-${idx}`,
        pageNumber: idx + 1,
        originalDataUrl: multiSourceUrl,
        processedDataUrl: item.dataUrl,
        width: item.width,
        height: item.height,
        quad,
        edgeCurves: getDefaultEdgeCurves(quad),
        rotation: 0,
        filter: multiFilter,
        adjustments: { ...DEFAULT_ADJUSTMENTS },
        ocrText: '',
        annotations: [],
        createdAt: now + idx,
      };
    });

    if (mode === 'single_doc') {
      onCreateDocumentFromPages(pages, 'Receipt', true);
      onStatus(`Saved ${pages.length}-page Multi-Receipt packet to your library.`);
    } else {
      pages.forEach((pg, idx) => {
        onCreateDocumentFromPages(
          [{ ...pg, pageNumber: 1 }],
          `Receipt_${idx + 1}`,
          idx === pages.length - 1
        );
      });
      onStatus(`Created ${pages.length} separate Receipt documents in your library.`);
    }
  };

  // --- LONG-RECEIPT PANORAMA STITCHER ---
  const runPanoramaStitch = async (
    frames: string[],
    filter: FilterPreset,
    overrides?: Record<number, number>,
    recordAutoBaseline = true
  ) => {
    if (frames.length < 2) {
      setStitchedResult(null);
      setAutoSeamOverlaps([]);
      return;
    }
    setStitchBusy(true);
    try {
      const stitched = await stitchReceiptDataUrls(frames, overrides);
      if (recordAutoBaseline) {
        setAutoSeamOverlaps(stitched.seams.map((s) => s.overlapPx));
      }
      let enhancedDataUrl = stitched.dataUrl;
      if (filter !== 'original') {
        const proc = await processPageNonDestructive(stitched.dataUrl, {
          quad: IDENTITY_QUAD,
          edgeCurves: getDefaultEdgeCurves(IDENTITY_QUAD),
          rotation: 0,
          filter,
          adjustments: { ...DEFAULT_ADJUSTMENTS },
          maxDim: 2600,
        });
        enhancedDataUrl = proc.dataUrl;
      }
      setStitchedResult({
        rawDataUrl: stitched.dataUrl,
        enhancedDataUrl,
        width: stitched.width,
        height: stitched.height,
        seams: stitched.seams,
      });
      if (recordAutoBaseline) {
        const avgConf = Math.round(
          (stitched.seams.reduce((acc, s) => acc + s.confidence, 0) /
            Math.max(1, stitched.seams.length)) *
            100
        );
        onStatus(
          `Stitched ${frames.length} overlapping frames into 1 seamless receipt (${stitched.width}×${stitched.height}px · ${avgConf}% avg seam match).`
        );
      }
    } catch (err) {
      onError(
        err instanceof Error
          ? err.message
          : 'Could not stitch frames — make sure consecutive photos overlap vertically by ~25%.'
      );
    } finally {
      setStitchBusy(false);
    }
  };

  const handleLoadLongReceiptDemo = () => {
    const demoFrames = renderLongReceiptDemoFrames();
    setStitchFrames(demoFrames);
    setManualOverlapOverrides({});
    void runPanoramaStitch(demoFrames, stitchFilter, undefined, true);
  };

  const handleUploadStitchFrames = async (files: FileList) => {
    setStitchBusy(true);
    try {
      const next: string[] = [...stitchFrames];
      for (const file of Array.from(files)) {
        if (!file.type.startsWith('image/')) continue;
        const raw = await readFileAsDataUrl(file);
        const capped = await capImageDataUrlToArchivalDpi(raw);
        next.push(capped.dataUrl);
      }
      setStitchFrames(next);
      setManualOverlapOverrides({});
      if (next.length >= 2) {
        await runPanoramaStitch(next, stitchFilter, undefined, true);
      } else {
        onStatus('Added frame 1. Add at least 1 more overlapping receipt frame to stitch.');
      }
    } finally {
      setStitchBusy(false);
    }
  };

  const handleMoveStitchFrame = (idx: number, direction: -1 | 1) => {
    const target = idx + direction;
    if (target < 0 || target >= stitchFrames.length) return;
    const reordered = [...stitchFrames];
    [reordered[idx], reordered[target]] = [reordered[target], reordered[idx]];
    setStitchFrames(reordered);
    setManualOverlapOverrides({});
    if (reordered.length >= 2) {
      void runPanoramaStitch(reordered, stitchFilter, undefined, true);
    }
  };

  const handleNudgeSeamOverlap = (seamIdx: number, deltaPx: number) => {
    const baseOverlap =
      autoSeamOverlaps[seamIdx] ?? stitchedResult?.seams[seamIdx]?.overlapPx ?? 60;
    const nextOverlap = Math.max(0, Math.round(baseOverlap + deltaPx));
    const nextOverrides: Record<number, number> = { ...manualOverlapOverrides };
    if (deltaPx === 0) {
      delete nextOverrides[seamIdx];
    } else {
      nextOverrides[seamIdx] = nextOverlap;
    }
    setManualOverlapOverrides(nextOverrides);
    void runPanoramaStitch(stitchFrames, stitchFilter, nextOverrides, false);
  };

  const handleChangeStitchFilter = async (nextFilter: FilterPreset) => {
    setStitchFilter(nextFilter);
    if (!stitchedResult) return;
    setStitchBusy(true);
    try {
      if (nextFilter === 'original') {
        setStitchedResult({ ...stitchedResult, enhancedDataUrl: stitchedResult.rawDataUrl });
      } else {
        const proc = await processPageNonDestructive(stitchedResult.rawDataUrl, {
          quad: IDENTITY_QUAD,
          edgeCurves: getDefaultEdgeCurves(IDENTITY_QUAD),
          rotation: 0,
          filter: nextFilter,
          adjustments: { ...DEFAULT_ADJUSTMENTS },
          maxDim: 2600,
        });
        setStitchedResult({ ...stitchedResult, enhancedDataUrl: proc.dataUrl });
      }
    } finally {
      setStitchBusy(false);
    }
  };

  const handleSaveStitchedReceipt = () => {
    if (!stitchedResult) return;
    const now = Date.now();
    const page: ScanPage = {
      id: `page-${now}-panorama`,
      pageNumber: 1,
      originalDataUrl: stitchedResult.rawDataUrl,
      processedDataUrl: stitchedResult.enhancedDataUrl,
      width: stitchedResult.width,
      height: stitchedResult.height,
      quad: IDENTITY_QUAD,
      edgeCurves: getDefaultEdgeCurves(IDENTITY_QUAD),
      rotation: 0,
      filter: stitchFilter,
      adjustments: { ...DEFAULT_ADJUSTMENTS },
      ocrText: '',
      annotations: [],
      createdAt: now,
    };
    onCreateDocumentFromPages([page], 'Long_Receipt', true);
    onStatus('Saved seamless Long-Receipt panorama to your Documents library.');
  };

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-lg font-semibold text-neutral-950 dark:text-neutral-100">
          Optical Capture Lab
        </h2>
        <p className="text-sm text-neutral-500 dark:text-neutral-400">
          Split multiple receipts photographed in a single desk shot, or stitch overlapping photos of an extra-long grocery or pharmacy receipt into one seamless page.
        </p>
      </div>

      {/* Mode Switcher */}
      <div className="grid grid-cols-2 gap-2 p-1 rounded-2xl bg-[#F4F4F6] dark:bg-white/[0.05] border border-black/[0.05] dark:border-white/[0.08]">
        <button
          type="button"
          data-testid="tab-multi-receipt"
          onClick={() => setLabMode('multi_receipt')}
          className={`min-h-[40px] px-3 py-2 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap cursor-pointer ${
            labMode === 'multi_receipt'
              ? 'bg-[#0B0B0D] dark:bg-[#E0531E] text-white'
              : 'text-neutral-600 dark:text-neutral-300 hover:text-neutral-950 dark:hover:text-white'
          }`}
        >
          <Scissors className="w-4 h-4 shrink-0" />
          Multi-Receipt Auto-Split
        </button>
        <button
          type="button"
          data-testid="tab-long-receipt"
          onClick={() => setLabMode('long_receipt')}
          className={`min-h-[40px] px-3 py-2 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap cursor-pointer ${
            labMode === 'long_receipt'
              ? 'bg-[#0B0B0D] dark:bg-[#E0531E] text-white'
              : 'text-neutral-600 dark:text-neutral-300 hover:text-neutral-950 dark:hover:text-white'
          }`}
        >
          <Layers className="w-4 h-4 shrink-0" />
          Long-Receipt Stitcher
        </button>
      </div>

      {/* MULTI-RECEIPT AUTO-SPLIT WORKBENCH */}
      {labMode === 'multi_receipt' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <label className="min-h-[40px] px-4 py-2 rounded-xl bg-[#0B0B0D] dark:bg-[#E0531E] hover:bg-neutral-800 dark:hover:bg-[#C83E14] text-white text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap cursor-pointer">
                <Upload className="w-4 h-4" />
                Upload Multi-Receipt Photo
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleUploadMultiReceiptPhoto(f);
                    e.target.value = '';
                  }}
                />
              </label>
              <button
                type="button"
                data-testid="load-multi-receipt-demo-btn"
                disabled={multiBusy}
                onClick={handleLoadMultiReceiptDemo}
                className="min-h-[40px] px-3.5 py-2 rounded-xl border border-black/15 dark:border-white/15 bg-white dark:bg-[#1F1A1A] hover:border-[#C83E14] text-neutral-800 dark:text-neutral-100 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5 text-[#C83E14] dark:text-[#F49342]" />
                Load 3-Receipt Table Demo
              </button>
            </div>

            <select
              value={multiFilter}
              onChange={(e) => void handleChangeMultiFilter(e.target.value as FilterPreset)}
              aria-label="Output enhancement filter for split receipts"
              className="h-10 px-3 rounded-xl border border-black/10 dark:border-white/10 bg-white dark:bg-[#1F1A1A] text-xs font-medium text-neutral-800 dark:text-neutral-100"
            >
              <option value="thermal_receipt">Thermal Receipt Ink Booster</option>
              <option value="document">Document Pro</option>
              <option value="stamp_signature">Stamp &amp; Signature</option>
              <option value="original">Original Color</option>
            </select>
          </div>

          {multiBusy && (
            <div className="p-6 rounded-2xl border border-black/[0.06] dark:border-white/[0.08] bg-[#F7F7F9] dark:bg-white/[0.03] flex items-center justify-center gap-2 text-xs font-medium text-neutral-600 dark:text-neutral-300">
              <RefreshCw className="w-4 h-4 animate-spin text-[#C83E14]" />
              Segmenting table receipts &amp; dewarp-cropping each sheet…
            </div>
          )}

          {!multiSourceUrl && !multiBusy && (
            <div className="p-8 rounded-2xl border border-dashed border-black/15 dark:border-white/15 text-center space-y-2">
              <Receipt className="w-8 h-8 mx-auto text-neutral-400" />
              <div className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                Photograph 2–8 receipts side-by-side on a desk
              </div>
              <p className="text-xs text-neutral-500 dark:text-neutral-400 max-w-md mx-auto">
                PCA oriented-bounding-box segmentation detects each tilted receipt automatically and extracts them as straightened, thermal-enhanced pages.
              </p>
            </div>
          )}

          {multiSourceUrl && !multiBusy && (
            <div className="space-y-4">
              {/* Source Photo with Live Detected OBB Quads */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-neutral-800 dark:text-neutral-200">
                    Detected Table Regions
                  </span>
                  <div className="flex items-center gap-3">
                    {excludedRegionIds.size > 0 && (
                      <button
                        type="button"
                        data-testid="restore-all-regions-btn"
                        onClick={() => setExcludedRegionIds(new Set())}
                        className="text-xs font-medium text-[#C83E14] dark:text-[#F49342] hover:underline inline-flex items-center gap-1 cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        Restore all ({excludedRegionIds.size})
                      </button>
                    )}
                    <span
                      data-testid="detected-receipts-count"
                      className="font-mono tabular-nums font-semibold text-emerald-700 dark:text-emerald-400"
                    >
                      {excludedRegionIds.size > 0
                        ? `${activeSplitItems.length} of ${detectedRegions.length} selected`
                        : `${detectedRegions.length} receipt${detectedRegions.length === 1 ? '' : 's'} detected`}
                    </span>
                  </div>
                </div>
                <div className="rounded-2xl overflow-hidden border border-black/10 dark:border-white/10 bg-[#111114] flex items-center justify-center p-2">
                  <div className="relative inline-block max-w-full">
                    <img
                      src={multiSourceUrl}
                      alt="Multi-receipt desk photo"
                      className="block max-h-[300px] w-auto max-w-full rounded-lg"
                    />
                    <svg
                      viewBox="0 0 100 100"
                      preserveAspectRatio="none"
                      className="absolute inset-0 w-full h-full pointer-events-none"
                    >
                      {detectedRegions.map((reg) => {
                        const isExcluded = excludedRegionIds.has(reg.id);
                        const pts = reg.quad
                          .map((p) => `${(p.x * 100).toFixed(2)},${(p.y * 100).toFixed(2)}`)
                          .join(' ');
                        return (
                          <polygon
                            key={reg.id}
                            points={pts}
                            fill={isExcluded ? 'rgba(115, 115, 115, 0.22)' : 'rgba(16, 185, 129, 0.16)'}
                            stroke={isExcluded ? '#737373' : '#10B981'}
                            strokeWidth="2"
                            strokeDasharray={isExcluded ? '4 3' : undefined}
                            vectorEffect="non-scaling-stroke"
                          />
                        );
                      })}
                    </svg>
                    {detectedRegions.map((reg, idx) => {
                      const isExcluded = excludedRegionIds.has(reg.id);
                      const cx = (reg.quad[0].x + reg.quad[2].x) * 50;
                      const cy = (reg.quad[0].y + reg.quad[2].y) * 50;
                      return (
                        <button
                          key={`${reg.id}-badge`}
                          type="button"
                          onClick={() => toggleRegionExcluded(reg.id)}
                          title={isExcluded ? `Restore receipt #${idx + 1}` : `Dismiss receipt #${idx + 1}`}
                          style={{ left: `${cx}%`, top: `${cy}%` }}
                          className={`absolute -translate-x-1/2 -translate-y-1/2 w-7 h-7 rounded-full border-2 text-xs font-mono font-bold flex items-center justify-center shadow-md cursor-pointer transition-opacity ${
                            isExcluded
                              ? 'bg-neutral-800/85 border-neutral-400 text-neutral-400 line-through opacity-75'
                              : 'bg-[#0B0B0D]/90 border-emerald-400 text-white'
                          }`}
                        >
                          {idx + 1}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Extracted Individual Receipt Cards with Dismiss/Restore */}
              {splitPreviews.length > 0 && (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    {splitPreviews.map((item, idx) => {
                      const isExcluded = excludedRegionIds.has(item.regionId);
                      return (
                        <div
                          key={item.id}
                          className={`rounded-xl border p-2.5 space-y-2 transition-opacity ${
                            isExcluded
                              ? 'border-dashed border-neutral-300 dark:border-white/15 bg-neutral-100/60 dark:bg-white/[0.015] opacity-55'
                              : 'border-black/[0.07] dark:border-white/[0.08] bg-[#F7F7F9] dark:bg-white/[0.03]'
                          }`}
                        >
                          <div className="relative aspect-[3/4] rounded-lg overflow-hidden bg-white border border-black/[0.06]">
                            <img
                              src={item.dataUrl}
                              alt={`Split receipt ${idx + 1}`}
                              className="w-full h-full object-contain"
                            />
                            <button
                              type="button"
                              data-testid={`toggle-receipt-region-${idx + 1}`}
                              onClick={() => toggleRegionExcluded(item.regionId)}
                              aria-label={isExcluded ? `Restore receipt ${idx + 1}` : `Dismiss receipt ${idx + 1}`}
                              className={`absolute top-1.5 right-1.5 min-h-[28px] px-2 rounded-lg text-[10px] font-semibold inline-flex items-center gap-1 shadow-sm cursor-pointer ${
                                isExcluded
                                  ? 'bg-[#0B0B0D] text-white'
                                  : 'bg-white/95 hover:bg-red-50 text-neutral-700 hover:text-red-600 border border-black/10'
                              }`}
                            >
                              {isExcluded ? (
                                <>
                                  <RotateCcw className="w-3 h-3" />
                                  Restore
                                </>
                              ) : (
                                <X className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                          <div className="flex items-center justify-between text-[11px]">
                            <span
                              className={`font-semibold ${
                                isExcluded
                                  ? 'line-through text-neutral-400'
                                  : 'text-neutral-900 dark:text-neutral-100'
                              }`}
                            >
                              Receipt #{idx + 1}
                            </span>
                            <span className="font-mono tabular-nums text-neutral-500 dark:text-neutral-400">
                              {item.width}×{item.height}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2 border-t border-black/[0.06] dark:border-white/[0.08]">
                    <button
                      type="button"
                      data-testid="split-save-separate-docs-btn"
                      disabled={activeSplitItems.length === 0}
                      onClick={() => handleSaveSplitReceipts('separate_docs')}
                      className="min-h-[40px] px-4 py-2 rounded-xl border border-black/15 dark:border-white/15 bg-white dark:bg-[#1F1A1A] hover:border-[#C83E14] disabled:opacity-45 text-neutral-900 dark:text-neutral-100 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                    >
                      <Receipt className="w-3.5 h-3.5" />
                      Save as {activeSplitItems.length} Separate Docs
                    </button>
                    <button
                      type="button"
                      data-testid="split-save-single-doc-btn"
                      disabled={activeSplitItems.length === 0}
                      onClick={() => handleSaveSplitReceipts('single_doc')}
                      className="min-h-[40px] px-4 py-2 rounded-xl bg-[#0B0B0D] dark:bg-[#E0531E] hover:bg-neutral-800 dark:hover:bg-[#C83E14] disabled:opacity-45 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                    >
                      <Check className="w-4 h-4" />
                      Save as {activeSplitItems.length}-Page Doc
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* LONG-RECEIPT PANORAMA STITCHER WORKBENCH */}
      {labMode === 'long_receipt' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <label className="min-h-[40px] px-4 py-2 rounded-xl bg-[#0B0B0D] dark:bg-[#E0531E] hover:bg-neutral-800 dark:hover:bg-[#C83E14] text-white text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap cursor-pointer">
                <Upload className="w-4 h-4" />
                Add Overlapping Frames
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.length) {
                      void handleUploadStitchFrames(e.target.files);
                      e.target.value = '';
                    }
                  }}
                />
              </label>
              <button
                type="button"
                data-testid="load-long-receipt-demo-btn"
                disabled={stitchBusy}
                onClick={handleLoadLongReceiptDemo}
                className="min-h-[40px] px-3.5 py-2 rounded-xl border border-black/15 dark:border-white/15 bg-white dark:bg-[#1F1A1A] hover:border-[#C83E14] text-neutral-800 dark:text-neutral-100 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5 text-[#C83E14] dark:text-[#F49342]" />
                Load 3-Frame Long Receipt Demo
              </button>
            </div>

            <select
              value={stitchFilter}
              onChange={(e) => void handleChangeStitchFilter(e.target.value as FilterPreset)}
              aria-label="Output enhancement filter for stitched receipt"
              className="h-10 px-3 rounded-xl border border-black/10 dark:border-white/10 bg-white dark:bg-[#1F1A1A] text-xs font-medium text-neutral-800 dark:text-neutral-100"
            >
              <option value="thermal_receipt">Thermal Receipt Ink Booster</option>
              <option value="document">Document Pro</option>
              <option value="original">Original Color</option>
            </select>
          </div>

          {stitchBusy && (
            <div className="p-6 rounded-2xl border border-black/[0.06] dark:border-white/[0.08] bg-[#F7F7F9] dark:bg-white/[0.03] flex items-center justify-center gap-2 text-xs font-medium text-neutral-600 dark:text-neutral-300">
              <RefreshCw className="w-4 h-4 animate-spin text-[#C83E14]" />
              Pre-deskewing frames, aligning text lines via ZNCC &amp; blending minimum-error seams…
            </div>
          )}

          {stitchFrames.length === 0 && !stitchBusy && (
            <div className="p-8 rounded-2xl border border-dashed border-black/15 dark:border-white/15 text-center space-y-2">
              <Layers className="w-8 h-8 mx-auto text-neutral-400" />
              <div className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                Upload 2–6 overlapping photos of a tall receipt
              </div>
              <p className="text-xs text-neutral-500 dark:text-neutral-400 max-w-md mx-auto">
                Overlap consecutive sections by 25–35%. Frames are auto-deskewed, aligned via Zero-Mean Normalized Cross-Correlation, and feathered between lines.
              </p>
            </div>
          )}

          {stitchFrames.length > 0 && !stitchBusy && (
            <div className="space-y-4">
              {/* Source Overlapping Frames Strip with Reorder Controls */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-neutral-800 dark:text-neutral-200">
                    Input Frames ({stitchFrames.length}) — Top to Bottom Order
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setStitchFrames([]);
                      setStitchedResult(null);
                      setAutoSeamOverlaps([]);
                      setManualOverlapOverrides({});
                    }}
                    className="text-neutral-500 hover:text-red-600 text-xs cursor-pointer"
                  >
                    Clear frames
                  </button>
                </div>
                <div className="flex items-center gap-2.5 overflow-x-auto pb-1">
                  {stitchFrames.map((frame, idx) => (
                    <div
                      key={idx}
                      className="relative shrink-0 w-28 rounded-xl border border-black/10 dark:border-white/10 bg-[#F7F7F9] dark:bg-white/[0.04] p-1.5 space-y-1.5"
                    >
                      <img
                        src={frame}
                        alt={`Receipt section ${idx + 1}`}
                        className="w-full h-28 object-cover rounded-lg bg-white"
                      />
                      <div className="flex items-center justify-between gap-1 text-[10px] font-mono text-neutral-600 dark:text-neutral-300">
                        <div className="inline-flex items-center gap-0.5">
                          <button
                            type="button"
                            data-testid={`move-frame-left-${idx}`}
                            disabled={idx === 0}
                            aria-label={`Move frame ${idx + 1} earlier`}
                            onClick={() => handleMoveStitchFrame(idx, -1)}
                            className="p-0.5 rounded hover:bg-black/10 dark:hover:bg-white/10 disabled:opacity-30 cursor-pointer"
                          >
                            <ChevronLeft className="w-3.5 h-3.5" />
                          </button>
                          <span className="tabular-nums">#{idx + 1}</span>
                          <button
                            type="button"
                            data-testid={`move-frame-right-${idx}`}
                            disabled={idx === stitchFrames.length - 1}
                            aria-label={`Move frame ${idx + 1} later`}
                            onClick={() => handleMoveStitchFrame(idx, 1)}
                            className="p-0.5 rounded hover:bg-black/10 dark:hover:bg-white/10 disabled:opacity-30 cursor-pointer"
                          >
                            <ChevronRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <button
                          type="button"
                          aria-label={`Remove frame ${idx + 1}`}
                          onClick={() => {
                            const updated = stitchFrames.filter((_, i) => i !== idx);
                            setStitchFrames(updated);
                            setManualOverlapOverrides({});
                            if (updated.length >= 2) {
                              void runPanoramaStitch(updated, stitchFilter, undefined, true);
                            } else {
                              setStitchedResult(null);
                            }
                          }}
                          className="text-neutral-400 hover:text-red-600 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Seam Alignment Telemetry, Per-Seam Nudge Sliders & Stitched Composite Preview */}
              {stitchedResult && (
                <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-start">
                  <div className="md:col-span-5 space-y-3">
                    <div
                      data-testid="stitched-seams-summary"
                      className="p-3.5 rounded-2xl border border-black/[0.07] dark:border-white/[0.08] bg-[#F7F7F9] dark:bg-white/[0.03] space-y-2.5"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-neutral-900 dark:text-neutral-100">
                          Seam Alignment &amp; Fine Nudge
                        </span>
                        <span className="font-mono tabular-nums text-neutral-500 shrink-0 whitespace-nowrap">
                          {stitchedResult.width}×{stitchedResult.height}px
                        </span>
                      </div>
                      <div className="divide-y divide-black/[0.06] dark:divide-white/[0.06]">
                        {stitchedResult.seams.map((seam, idx) => {
                          const baseOverlap = autoSeamOverlaps[idx] ?? seam.overlapPx;
                          const currentNudge =
                            typeof manualOverlapOverrides[idx] === 'number'
                              ? manualOverlapOverrides[idx] - baseOverlap
                              : 0;
                          return (
                            <div key={idx} className="py-2.5 space-y-1.5">
                              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-xs">
                                <span className="text-neutral-700 dark:text-neutral-200 font-medium whitespace-nowrap">
                                  Frame {idx + 1} → {idx + 2}
                                </span>
                                <span className="font-mono tabular-nums text-[11px] text-neutral-700 dark:text-neutral-200 whitespace-nowrap">
                                  {seam.overlapPx}px · Drift {seam.shiftX >= 0 ? '+' : ''}
                                  {seam.shiftX}px ·{' '}
                                  <strong className="text-emerald-700 dark:text-emerald-400">
                                    {Math.round(seam.confidence * 100)}%
                                  </strong>
                                </span>
                              </div>
                              <div className="flex items-center gap-2 text-[11px]">
                                <span className="text-neutral-500 dark:text-neutral-400 whitespace-nowrap">
                                  Nudge
                                </span>
                                <input
                                  type="range"
                                  data-testid={`seam-nudge-slider-${idx}`}
                                  min={-25}
                                  max={25}
                                  step={1}
                                  value={currentNudge}
                                  aria-label={`Nudge overlap for seam ${idx + 1}`}
                                  onChange={(e) => handleNudgeSeamOverlap(idx, Number(e.target.value))}
                                  className="flex-1 accent-[#C83E14] h-1.5 cursor-pointer"
                                />
                                <span className="font-mono tabular-nums w-11 text-right text-neutral-600 dark:text-neutral-300">
                                  {currentNudge > 0 ? `+${currentNudge}` : currentNudge}px
                                </span>
                                {currentNudge !== 0 && (
                                  <button
                                    type="button"
                                    onClick={() => handleNudgeSeamOverlap(idx, 0)}
                                    className="text-[10px] font-medium text-[#C83E14] dark:text-[#F49342] hover:underline cursor-pointer"
                                  >
                                    Reset
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    <button
                      type="button"
                      data-testid="save-stitched-receipt-btn"
                      onClick={handleSaveStitchedReceipt}
                      className="w-full min-h-[42px] px-4 py-2.5 rounded-xl bg-[#0B0B0D] dark:bg-[#E0531E] hover:bg-neutral-800 dark:hover:bg-[#C83E14] text-white text-xs font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer"
                    >
                      <Check className="w-4 h-4" />
                      Save Stitched Receipt to Library
                    </button>
                  </div>

                  <div className="md:col-span-7">
                    <div
                      data-testid="stitched-receipt-preview"
                      className="rounded-2xl border border-black/10 dark:border-white/10 bg-[#F4F4F6] dark:bg-[#0F0D0D] p-3 max-h-[440px] overflow-y-auto"
                    >
                      <img
                        src={stitchedResult.enhancedDataUrl}
                        alt="Seamless stitched long receipt preview"
                        className="w-full max-w-[340px] mx-auto block rounded-lg shadow-md bg-white"
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

