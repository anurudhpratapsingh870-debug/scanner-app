import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeftRight, Search, Sparkles } from 'lucide-react';
import type { DeblurStageConfig } from '../vision/imageProcessor';

export interface BeforeAfterComparisonSliderProps {
  /** Original (before restoration) image data URL */
  beforeImageUrl: string;
  /** Processed (after 3-stage de-blur & filter restoration) image data URL */
  afterImageUrl: string;
  /** Current split percentage (0..100, where 0 = 100% After, 100 = 100% Before) */
  splitPercent: number;
  /** Callback when user swipes, drags, clicks, or uses keyboard arrows to change split */
  onChangeSplitPercent: (nextPercent: number) => void;
  /** Active 3-stage de-blur strength configuration for telemetry badge */
  stageConfig?: Required<DeblurStageConfig>;
  /** Active filter label */
  filterLabel?: string;
  /** Optional className for container */
  className?: string;
}

/**
 * Computes mean gradient magnitude (edge crispness energy) on an RGBA canvas patch
 * so the 3x Dual-Loupe can display live before-vs-after sharpness gain telemetry.
 */
function measureCanvasPatchCrispness(ctx: CanvasRenderingContext2D, size: number): number {
  try {
    const data = ctx.getImageData(0, 0, size, size).data;
    let gradSum = 0;
    let count = 0;
    for (let y = 1; y < size - 1; y += 2) {
      for (let x = 1; x < size - 1; x += 2) {
        const idx = (y * size + x) * 4;
        const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
        const idxR = idx + 4;
        const lumR = 0.299 * data[idxR] + 0.587 * data[idxR + 1] + 0.114 * data[idxR + 2];
        const idxD = idx + size * 4;
        const lumD = 0.299 * data[idxD] + 0.587 * data[idxD + 1] + 0.114 * data[idxD + 2];
        gradSum += Math.abs(lum - lumR) + Math.abs(lum - lumD);
        count++;
      }
    }
    return count > 0 ? gradSum / count : 0;
  } catch {
    return 0;
  }
}

/**
 * Interactive Before / After split-curtain comparison component for `DocumentEditorView`.
 * Overlays the original blurry/unrestored capture and the 3-stage restored output,
 * supporting pointer/touch swipe anywhere on the stage, handle dragging, keyboard
 * arrow nudging, quick 1-click split presets (Before, 50/50, After), and a toggleable
 * 3x Dual-Loupe Side-by-Side Glyph Inspector with live crispness gain readout.
 */
export const BeforeAfterComparisonSlider: React.FC<BeforeAfterComparisonSliderProps> = ({
  beforeImageUrl,
  afterImageUrl,
  splitPercent,
  onChangeSplitPercent,
  stageConfig,
  filterLabel,
  className = '',
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const isDraggingRef = useRef(false);

  // 3x Dual-Loupe Glyph Inspector state & refs
  const [loupeEnabled, setLoupeEnabled] = useState(false);
  const [loupePoint, setLoupePoint] = useState<{ x: number; y: number }>({ x: 0.28, y: 0.21 });
  const [crispnessGainPct, setCrispnessGainPct] = useState<number | null>(null);
  const beforeImgRef = useRef<HTMLImageElement | null>(null);
  const afterImgRef = useRef<HTMLImageElement | null>(null);
  const [imagesLoadedVersion, setImagesLoadedVersion] = useState(0);
  const beforeLoupeCanvasRef = useRef<HTMLCanvasElement>(null);
  const afterLoupeCanvasRef = useRef<HTMLCanvasElement>(null);

  const clampSplit = (val: number) => Math.max(2, Math.min(98, Number(val.toFixed(1))));

  // Preload before & after HTMLImageElements for 60fps Dual-Loupe rendering
  useEffect(() => {
    let cancelled = false;
    const bImg = new Image();
    bImg.crossOrigin = 'anonymous';
    bImg.onload = () => {
      if (!cancelled) {
        beforeImgRef.current = bImg;
        setImagesLoadedVersion((v) => v + 1);
      }
    };
    bImg.src = beforeImageUrl;

    const aImg = new Image();
    aImg.crossOrigin = 'anonymous';
    aImg.onload = () => {
      if (!cancelled) {
        afterImgRef.current = aImg;
        setImagesLoadedVersion((v) => v + 1);
      }
    };
    aImg.src = afterImageUrl;

    return () => {
      cancelled = true;
    };
  }, [beforeImageUrl, afterImageUrl]);

  // Render 3x magnified Before & After glyph patches whenever loupe is active or point/image changes
  useEffect(() => {
    if (!loupeEnabled) return;
    const bImg = beforeImgRef.current;
    const aImg = afterImgRef.current;
    const bCanvas = beforeLoupeCanvasRef.current;
    const aCanvas = afterLoupeCanvasRef.current;
    if (!bImg || !aImg || !bCanvas || !aCanvas) return;

    const drawSize = 112;
    const drawPatch = (
      img: HTMLImageElement,
      canvas: HTMLCanvasElement,
      crosshairColor: string
    ): number => {
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return 0;
      const srcW = img.naturalWidth || img.width;
      const srcH = img.naturalHeight || img.height;
      if (srcW <= 0 || srcH <= 0) return 0;

      // 3x optical magnification window (crop ~1/6th of min dimension)
      const patchSize = Math.max(36, Math.round(Math.min(srcW, srcH) / 6.2));
      const sx = Math.max(0, Math.min(srcW - patchSize, loupePoint.x * srcW - patchSize / 2));
      const sy = Math.max(0, Math.min(srcH - patchSize, loupePoint.y * srcH - patchSize / 2));

      ctx.clearRect(0, 0, drawSize, drawSize);
      ctx.imageSmoothingEnabled = false; // preserve crisp pixel edges at 300% zoom
      ctx.drawImage(img, sx, sy, patchSize, patchSize, 0, 0, drawSize, drawSize);

      const sharpness = measureCanvasPatchCrispness(ctx, drawSize);

      // Subtle optical crosshair reticle
      const mid = drawSize / 2;
      ctx.strokeStyle = crosshairColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(mid - 10, mid);
      ctx.lineTo(mid - 3, mid);
      ctx.moveTo(mid + 3, mid);
      ctx.lineTo(mid + 10, mid);
      ctx.moveTo(mid, mid - 10);
      ctx.lineTo(mid, mid - 3);
      ctx.moveTo(mid, mid + 3);
      ctx.lineTo(mid, mid + 10);
      ctx.stroke();

      return sharpness;
    };

    const beforeCrisp = drawPatch(bImg, bCanvas, 'rgba(251, 191, 36, 0.75)');
    const afterCrisp = drawPatch(aImg, aCanvas, 'rgba(52, 211, 153, 0.85)');

    if (beforeCrisp > 0.5) {
      const deltaPct = Math.round(((afterCrisp - beforeCrisp) / beforeCrisp) * 100);
      setCrispnessGainPct(deltaPct);
    } else {
      setCrispnessGainPct(null);
    }
  }, [loupeEnabled, loupePoint, imagesLoadedVersion]);

  const updateSplitFromClientX = useCallback(
    (clientX: number) => {
      const container = containerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = ((clientX - rect.left) / rect.width) * 100;
      onChangeSplitPercent(clampSplit(pct));
    },
    [onChangeSplitPercent]
  );

  const updateLoupeFromClient = useCallback((clientX: number, clientY: number) => {
    const container = containerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = Math.max(0.05, Math.min(0.95, (clientX - rect.left) / rect.width));
    const ny = Math.max(0.05, Math.min(0.95, (clientY - rect.top) / rect.height));
    setLoupePoint({ x: nx, y: ny });
  }, []);

  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      if (!isDraggingRef.current) return;
      updateSplitFromClientX(e.clientX);
      if (loupeEnabled) {
        updateLoupeFromClient(e.clientX, e.clientY);
      }
    };
    const onPointerUp = () => {
      isDraggingRef.current = false;
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
    };
  }, [updateSplitFromClientX, updateLoupeFromClient, loupeEnabled]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      onChangeSplitPercent(clampSplit(splitPercent - 5));
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      onChangeSplitPercent(clampSplit(splitPercent + 5));
    } else if (e.key === 'Home') {
      e.preventDefault();
      onChangeSplitPercent(5);
    } else if (e.key === 'End') {
      e.preventDefault();
      onChangeSplitPercent(95);
    }
  };

  const stageSummary = stageConfig
    ? `${stageConfig.overallStrength}% (${stageConfig.illuminationStrength}/${stageConfig.deconvolutionStrength}/${stageConfig.shockFilterStrength})`
    : '3-Stage Active';

  return (
    <div
      ref={containerRef}
      data-testid="before-after-comparison-overlay"
      onPointerMove={(e) => {
        if (loupeEnabled && !(e.target as HTMLElement).closest('[data-split-preset-bar="true"]')) {
          updateLoupeFromClient(e.clientX, e.clientY);
        }
      }}
      onPointerDown={(e) => {
        if ((e.target as HTMLElement).closest('[data-split-preset-bar="true"]')) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        isDraggingRef.current = true;
        updateSplitFromClientX(e.clientX);
        if (loupeEnabled) {
          updateLoupeFromClient(e.clientX, e.clientY);
        }
      }}
      className={`absolute inset-0 overflow-hidden select-none touch-none cursor-ew-resize z-20 ${className}`}
    >
      {/* Underlying Layer: AFTER (3-Stage De-Blurred & Restored Output) */}
      <img
        src={afterImageUrl}
        alt="After 3-stage de-blur restoration"
        draggable={false}
        className="absolute inset-0 w-full h-full object-cover pointer-events-none"
      />

      {/* Clipped Top Layer: BEFORE (Original Blurry / Unrestored Capture) */}
      <img
        src={beforeImageUrl}
        alt="Original raw capture before restoration"
        draggable={false}
        style={{
          clipPath: `inset(0 ${100 - splitPercent}% 0 0)`,
        }}
        className="absolute inset-0 w-full h-full object-cover pointer-events-none"
      />

      {/* Top-Left Badge: BEFORE */}
      <div className="absolute top-3 left-3 px-2.5 py-1 rounded-md bg-black/85 border border-white/15 text-[10px] font-mono font-bold text-amber-300 uppercase tracking-wider shadow-md pointer-events-none">
        Before · Raw
      </div>

      {/* Top-Right Badge: AFTER + 3-Stage Restoration Telemetry */}
      <div className="absolute top-3 right-3 px-2.5 py-1 rounded-md bg-emerald-950/92 border border-emerald-400/45 text-[10px] font-mono font-bold text-emerald-300 uppercase tracking-wider shadow-md flex items-center gap-1.5 pointer-events-none">
        <Sparkles className="w-3 h-3 text-emerald-400 shrink-0" />
        <span>
          After · {filterLabel ? `${filterLabel} · ` : ''}
          {stageSummary}
        </span>
      </div>

      {/* Target Sample Indicator Dot when 3x Dual-Loupe is active */}
      {loupeEnabled && (
        <div
          style={{
            left: `${loupePoint.x * 100}%`,
            top: `${loupePoint.y * 100}%`,
          }}
          className="absolute -translate-x-1/2 -translate-y-1/2 w-5 h-5 rounded-full border-2 border-emerald-400 shadow-[0_0_8px_rgba(16,185,129,0.9)] bg-emerald-500/15 pointer-events-none"
        />
      )}

      {/* Draggable Vertical Curtain Divider Line & Handle */}
      <div
        role="slider"
        tabIndex={0}
        aria-label="Before and After comparison split slider"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(splitPercent)}
        data-testid="before-after-slider-handle"
        onKeyDown={handleKeyDown}
        onPointerDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
          isDraggingRef.current = true;
        }}
        style={{ left: `${splitPercent}%` }}
        className="absolute inset-y-0 -translate-x-1/2 w-9 cursor-ew-resize flex items-center justify-center group focus:outline-none"
      >
        <div className="h-full w-0.5 bg-emerald-400 shadow-[0_0_10px_rgba(16,185,129,0.95)]" />
        <div className="absolute top-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-emerald-500 group-hover:bg-emerald-400 group-focus:ring-2 group-focus:ring-white border-2 border-white shadow-lg flex items-center justify-center text-white transition-transform group-hover:scale-105">
          <ArrowLeftRight className="w-4 h-4" />
        </div>
      </div>

      {/* 3x Dual-Loupe Side-by-Side Glyph Inspector */}
      {loupeEnabled && (
        <div
          data-testid="dual-glyph-loupe"
          className={`absolute left-3 z-30 rounded-xl bg-[#111114]/95 border border-white/20 shadow-2xl p-2 pointer-events-none transition-all ${
            loupePoint.y > 0.52 ? 'top-12' : 'bottom-14'
          }`}
        >
          <div className="flex items-center justify-between gap-2 mb-1.5 px-0.5 text-[10px] font-mono">
            <span className="font-bold text-white flex items-center gap-1">
              <Search className="w-3 h-3 text-emerald-400" />
              3× Glyph Inspector
            </span>
            {crispnessGainPct !== null && (
              <span
                data-testid="loupe-crispness-gain"
                className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
                  crispnessGainPct >= 0
                    ? 'bg-emerald-500/25 text-emerald-300'
                    : 'bg-amber-500/25 text-amber-300'
                }`}
              >
                {crispnessGainPct >= 0 ? `+${crispnessGainPct}%` : `${crispnessGainPct}%`} Edge Crispness
              </span>
            )}
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <div className="space-y-1">
              <div className="rounded-lg overflow-hidden border border-amber-400/50 bg-white">
                <canvas
                  ref={beforeLoupeCanvasRef}
                  width={112}
                  height={112}
                  className="w-[104px] h-[104px] block"
                />
              </div>
              <div className="text-center text-[9px] font-mono font-bold text-amber-300 uppercase">
                Before · Raw 3×
              </div>
            </div>
            <div className="space-y-1">
              <div className="rounded-lg overflow-hidden border border-emerald-400/60 bg-white">
                <canvas
                  ref={afterLoupeCanvasRef}
                  width={112}
                  height={112}
                  className="w-[104px] h-[104px] block"
                />
              </div>
              <div className="text-center text-[9px] font-mono font-bold text-emerald-300 uppercase">
                After · 3-Stage 3×
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Bottom-Right Floating Split Control Bar (3x Loupe + Quick Snap Presets + Split Percentage) */}
      <div
        data-split-preset-bar="true"
        onClick={(e) => e.stopPropagation()}
        className="absolute bottom-3 right-3 px-2.5 py-1 rounded-lg bg-[#111114]/92 border border-white/15 shadow-lg flex items-center gap-1.5 text-[11px] font-mono text-white cursor-default"
      >
        <button
          type="button"
          data-testid="toggle-dual-loupe-btn"
          aria-pressed={loupeEnabled}
          onClick={() => setLoupeEnabled((v) => !v)}
          className={`px-2 py-0.5 rounded inline-flex items-center gap-1 transition-colors cursor-pointer ${
            loupeEnabled
              ? 'bg-emerald-500 text-white font-bold'
              : 'text-neutral-200 hover:bg-white/10'
          }`}
        >
          <Search className="w-3 h-3" />
          3× Loupe
        </button>
        <span className="h-3.5 w-px bg-white/15" />
        <button
          type="button"
          data-testid="split-preset-before"
          onClick={() => onChangeSplitPercent(92)}
          className={`px-2 py-0.5 rounded transition-colors cursor-pointer ${
            splitPercent >= 85
              ? 'bg-amber-500/30 text-amber-300 font-bold'
              : 'text-neutral-300 hover:bg-white/10'
          }`}
        >
          Before
        </button>
        <button
          type="button"
          data-testid="split-preset-50"
          onClick={() => onChangeSplitPercent(50)}
          className={`px-2 py-0.5 rounded transition-colors cursor-pointer ${
            Math.abs(splitPercent - 50) <= 5
              ? 'bg-emerald-500/30 text-emerald-300 font-bold'
              : 'text-neutral-300 hover:bg-white/10'
          }`}
        >
          50 / 50
        </button>
        <button
          type="button"
          data-testid="split-preset-after"
          onClick={() => onChangeSplitPercent(8)}
          className={`px-2 py-0.5 rounded transition-colors cursor-pointer ${
            splitPercent <= 15
              ? 'bg-emerald-500/30 text-emerald-300 font-bold'
              : 'text-neutral-300 hover:bg-white/10'
          }`}
        >
          After
        </button>
        <span className="pl-1.5 border-l border-white/15 text-[10px] text-neutral-400 tabular-nums">
          {Math.round(splitPercent)}%
        </span>
      </div>
    </div>
  );
};
