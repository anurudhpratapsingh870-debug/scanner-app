import React, { useEffect, useRef } from 'react';
import type { Point } from '../types/document';

interface MagnifierLoupeProps {
  /** Normalized 0..1 coordinates of the handle currently being dragged */
  point: Point;
  /** Label of the active handle (e.g. "TL Corner", "Top Curve") */
  label: string;
  /** Source canvas, image, or video element to sample from */
  sourceElement: HTMLCanvasElement | HTMLImageElement | HTMLVideoElement | null;
  /** Optional fallback image data URL if sourceElement is not directly available */
  sourceDataUrl?: string;
  /** Accent color matching lock state ('emerald' | 'ember') */
  accent?: 'emerald' | 'ember';
  /** Zoom magnification factor (default 2.5x) */
  zoom?: number;
}

export const MagnifierLoupe: React.FC<MagnifierLoupeProps> = ({
  point,
  label,
  sourceElement,
  sourceDataUrl,
  accent = 'emerald',
  zoom = 2.5,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cachedImgRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    if (!sourceDataUrl) {
      cachedImgRef.current = null;
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      cachedImgRef.current = img;
    };
    img.src = sourceDataUrl;
  }, [sourceDataUrl]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const size = canvas.width;
    ctx.clearRect(0, 0, size, size);

    // Fill dark optical backdrop
    ctx.fillStyle = '#0F0F11';
    ctx.fillRect(0, 0, size, size);

    const src = sourceElement ?? cachedImgRef.current;
    if (src) {
      let srcW = 0;
      let srcH = 0;
      if (src instanceof HTMLVideoElement) {
        srcW = src.videoWidth || src.clientWidth;
        srcH = src.videoHeight || src.clientHeight;
      } else if (src instanceof HTMLImageElement) {
        srcW = src.naturalWidth || src.width;
        srcH = src.naturalHeight || src.height;
      } else {
        srcW = src.width;
        srcH = src.height;
      }

      if (srcW > 4 && srcH > 4) {
        const sampleW = size / zoom;
        const sampleH = size / zoom;
        const cx = point.x * srcW;
        const cy = point.y * srcH;
        const sx = cx - sampleW / 2;
        const sy = cy - sampleH / 2;

        try {
          ctx.drawImage(src, sx, sy, sampleW, sampleH, 0, 0, size, size);
        } catch {
          // Safe fallback if video frame is not ready
        }
      }
    }

    // Draw precision optical crosshairs & target reticle
    const strokeColor = accent === 'emerald' ? '#10B981' : '#E0531E';
    const half = size / 2;

    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, half);
    ctx.lineTo(size, half);
    ctx.moveTo(half, 0);
    ctx.lineTo(half, size);
    ctx.stroke();

    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 1.75;
    ctx.beginPath();
    ctx.moveTo(half - 16, half);
    ctx.lineTo(half - 4, half);
    ctx.moveTo(half + 4, half);
    ctx.lineTo(half + 16, half);
    ctx.moveTo(half, half - 16);
    ctx.lineTo(half, half - 4);
    ctx.moveTo(half, half + 4);
    ctx.lineTo(half, half + 16);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(half, half, 5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }, [point.x, point.y, sourceElement, sourceDataUrl, accent, zoom]);

  // Keep loupe visible inside container bounds: place above handle unless near top edge
  const isNearTop = point.y < 0.24;
  const isNearLeft = point.x < 0.16;
  const isNearRight = point.x > 0.84;

  const leftPct = isNearLeft ? 16 : isNearRight ? 84 : point.x * 100;
  const topPct = point.y * 100;

  return (
    <div
      data-testid="magnifier-loupe"
      style={{
        left: `${leftPct}%`,
        top: `${topPct}%`,
        transform: isNearTop ? 'translate(-50%, 24px)' : 'translate(-50%, -138px)',
      }}
      className="pointer-events-none absolute z-30 flex flex-col items-center"
    >
      <div
        className={`relative h-[112px] w-[112px] overflow-hidden rounded-full border-2 shadow-2xl ring-4 ring-black/60 ${
          accent === 'emerald' ? 'border-emerald-400' : 'border-[#E0531E]'
        }`}
      >
        <canvas ref={canvasRef} width={112} height={112} className="h-full w-full block" />
        <div className="absolute top-1.5 left-1/2 -translate-x-1/2 rounded bg-black/75 px-1.5 py-0.5 text-[9px] font-mono font-bold tracking-wider text-white uppercase">
          {zoom.toFixed(1)}x
        </div>
      </div>
      <div
        className={`mt-1.5 flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[10px] font-mono font-semibold text-white shadow-lg backdrop-blur-md ${
          accent === 'emerald'
            ? 'border-emerald-500/50 bg-emerald-950/90 text-emerald-200'
            : 'border-[#E0531E]/50 bg-zinc-950/90 text-amber-200'
        }`}
      >
        <span>{label}</span>
        <span className="opacity-75">
          {Math.round(point.x * 100)}%, {Math.round(point.y * 100)}%
        </span>
      </div>
    </div>
  );
};
