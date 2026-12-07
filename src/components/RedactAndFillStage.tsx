import React, { useMemo, useRef, useState } from 'react';
import { Calendar, Check, ShieldAlert, Trash2, Type as TypeIcon, X } from 'lucide-react';
import type { ScanPage } from '../types/document';
import {
  burnRedactionsAndStampsIntoImage,
  detectSensitivePii,
  scrubPiiFromOcrText,
  type FormFillStamp,
  type FormStampType,
  type RedactionBox,
} from '../vision/redactionEngine';

interface RedactAndFillStageProps {
  page: ScanPage;
  onApplyBurnedPage: (burnedDataUrl: string, updatedOcrText: string, message: string) => void;
}

export const RedactAndFillStage: React.FC<RedactAndFillStageProps> = ({
  page,
  onApplyBurnedPage,
}) => {
  const stageRef = useRef<HTMLDivElement>(null);
  const [subMode, setSubMode] = useState<'redact' | 'form'>('redact');
  const [redactions, setRedactions] = useState<RedactionBox[]>([]);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [dragCurrent, setDragCurrent] = useState<{ x: number; y: number } | null>(null);

  const [stampType, setStampType] = useState<FormStampType>('text');
  const [stampText, setStampText] = useState<string>('Approved — Finance');
  const [stampColor, setStampColor] = useState<string>('#111114');
  const [stamps, setStamps] = useState<FormFillStamp[]>([]);
  const [scrubOcr, setScrubOcr] = useState<boolean>(true);
  const [burning, setBurning] = useState<boolean>(false);

  const detectedPii = useMemo(() => detectSensitivePii(page.ocrText || ''), [page.ocrText]);

  const toNormalized = (e: React.PointerEvent<HTMLDivElement>): { x: number; y: number } => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return { x: 0, y: 0 };
    return {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const pt = toNormalized(e);
    if (subMode === 'redact') {
      e.currentTarget.setPointerCapture(e.pointerId);
      setDragStart(pt);
      setDragCurrent(pt);
    } else {
      const value =
        stampType === 'date'
          ? new Date().toISOString().slice(0, 10)
          : stampType === 'checkmark'
          ? '✓'
          : stampType === 'cross'
          ? '✕'
          : stampText.trim() || (stampType === 'initials' ? 'NS' : 'Filled');

      setStamps((prev) => [
        ...prev,
        {
          id: `st-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          type: stampType,
          x: pt.x,
          y: pt.y,
          text: value,
          color: stampColor,
        },
      ]);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (subMode !== 'redact' || !dragStart) return;
    setDragCurrent(toNormalized(e));
  };

  const handlePointerUp = () => {
    if (subMode !== 'redact' || !dragStart || !dragCurrent) return;
    const x = Math.min(dragStart.x, dragCurrent.x);
    const y = Math.min(dragStart.y, dragCurrent.y);
    const width = Math.abs(dragCurrent.x - dragStart.x);
    const height = Math.abs(dragCurrent.y - dragStart.y);
    if (width > 0.02 && height > 0.015) {
      setRedactions((prev) => [
        ...prev,
        { id: `red-${Date.now()}`, x, y, width, height },
      ]);
    }
    setDragStart(null);
    setDragCurrent(null);
  };

  const handleCommitPermanentBurn = async () => {
    if (redactions.length === 0 && stamps.length === 0 && !(scrubOcr && detectedPii.length > 0)) {
      return;
    }
    setBurning(true);
    try {
      const burned = await burnRedactionsAndStampsIntoImage(page.processedDataUrl, redactions, stamps);
      const nextOcr = scrubOcr && (redactions.length > 0 || detectedPii.length > 0)
        ? scrubPiiFromOcrText(page.ocrText || '')
        : page.ocrText || '';

      onApplyBurnedPage(
        burned.dataUrl,
        nextOcr,
        `Permanently burned ${redactions.length} redaction(s) & ${stamps.length} form stamp(s)${
          scrubOcr && detectedPii.length > 0 ? ' + scrubbed OCR PII' : ''
        }`
      );
      setRedactions([]);
      setStamps([]);
    } finally {
      setBurning(false);
    }
  };

  return (
    <div className="w-full max-w-2xl mx-auto space-y-3">
      {/* Mode Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-2xl bg-white dark:bg-[#171414] border border-black/[0.06] dark:border-white/[0.08]">
        <div className="flex items-center gap-1 p-1 rounded-full bg-[#F4F4F6] dark:bg-[#231F1F]">
          <button
            type="button"
            onClick={() => setSubMode('redact')}
            className={`px-3 py-1 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
              subMode === 'redact' ? 'bg-[#0B0B0D] dark:bg-[#E0531E] text-white' : 'text-zinc-600 dark:text-zinc-300'
            }`}
          >
            <ShieldAlert className="w-3.5 h-3.5" />
            Blackout Redact
          </button>
          <button
            type="button"
            onClick={() => setSubMode('form')}
            className={`px-3 py-1 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
              subMode === 'form' ? 'bg-[#0B0B0D] dark:bg-[#E0531E] text-white' : 'text-zinc-600 dark:text-zinc-300'
            }`}
          >
            <TypeIcon className="w-3.5 h-3.5" />
            Form Fill Stamps
          </button>
        </div>

        <div className="flex items-center gap-2">
          {(redactions.length > 0 || stamps.length > 0) && (
            <button
              type="button"
              onClick={() => {
                setRedactions([]);
                setStamps([]);
              }}
              className="px-2.5 py-1.5 rounded-full text-xs text-zinc-500 hover:text-red-600 inline-flex items-center gap-1 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Clear
            </button>
          )}
          <button
            type="button"
            disabled={burning || (redactions.length === 0 && stamps.length === 0 && detectedPii.length === 0)}
            onClick={() => void handleCommitPermanentBurn()}
            className="min-h-[34px] px-4 py-1.5 rounded-full bg-[#C83E14] hover:bg-[#A7310D] disabled:opacity-40 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Check className="w-3.5 h-3.5" />
            {burning ? 'Burning…' : 'Burn Permanently'}
          </button>
        </div>
      </div>

      {/* Sub-mode Controls */}
      {subMode === 'redact' ? (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-amber-50 dark:bg-[#231916] border border-amber-200/80 dark:border-[#C83E14]/30 text-xs">
          <div className="text-amber-900 dark:text-amber-200">
            Drag over any text to permanently black out pixels.
            {detectedPii.length > 0 && (
              <span className="ml-1.5 font-semibold">
                ({detectedPii.length} PII item{detectedPii.length === 1 ? '' : 's'} detected in OCR)
              </span>
            )}
          </div>
          <label className="inline-flex items-center gap-1.5 font-medium text-amber-950 dark:text-amber-100 cursor-pointer">
            <input
              type="checkbox"
              checked={scrubOcr}
              onChange={(e) => setScrubOcr(e.target.checked)}
              className="accent-[#C83E14]"
            />
            Scrub PII from PDF text layer
          </label>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2 p-2.5 rounded-xl bg-white dark:bg-[#171414] border border-black/[0.06] dark:border-white/[0.08] text-xs">
          {(
            [
              ['text', 'Text', TypeIcon],
              ['date', 'Today Date', Calendar],
              ['checkmark', 'Check ✓', Check],
              ['cross', 'Cross ✕', X],
              ['initials', 'Initials', TypeIcon],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setStampType(id)}
              className={`px-2.5 py-1 rounded-full font-medium cursor-pointer ${
                stampType === id
                  ? 'bg-[#C83E14] text-white'
                  : 'bg-[#F4F4F6] dark:bg-[#231F1F] text-zinc-700 dark:text-zinc-200'
              }`}
            >
              {label}
            </button>
          ))}
          {(stampType === 'text' || stampType === 'initials') && (
            <input
              type="text"
              value={stampText}
              onChange={(e) => setStampText(e.target.value)}
              placeholder={stampType === 'initials' ? 'e.g. A.S.' : 'Type form text…'}
              aria-label="Form stamp text"
              className="h-8 px-2.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#231F1F] text-xs flex-1 min-w-[140px]"
            />
          )}
          <input
            type="color"
            value={stampColor}
            onChange={(e) => setStampColor(e.target.value)}
            aria-label="Form stamp ink color"
            className="w-7 h-7 rounded cursor-pointer border-0"
          />
        </div>
      )}

      {/* Interactive Document Surface */}
      <div
        ref={stageRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        className="relative mx-auto max-w-md rounded-2xl overflow-hidden border border-black/[0.08] dark:border-white/[0.1] shadow-md select-none touch-none cursor-crosshair bg-white"
      >
        <img
          src={page.processedDataUrl}
          alt="Page for redaction and form fill"
          draggable={false}
          className="w-full h-auto block pointer-events-none"
        />

        {/* Drawn Blackout Redaction Boxes */}
        {redactions.map((box) => (
          <div
            key={box.id}
            style={{
              left: `${box.x * 100}%`,
              top: `${box.y * 100}%`,
              width: `${box.width * 100}%`,
              height: `${box.height * 100}%`,
            }}
            className="absolute bg-black border border-[#F2913D]/80"
          />
        ))}

        {/* Active Drag Preview */}
        {dragStart && dragCurrent && (
          <div
            style={{
              left: `${Math.min(dragStart.x, dragCurrent.x) * 100}%`,
              top: `${Math.min(dragStart.y, dragCurrent.y) * 100}%`,
              width: `${Math.abs(dragCurrent.x - dragStart.x) * 100}%`,
              height: `${Math.abs(dragCurrent.y - dragStart.y) * 100}%`,
            }}
            className="absolute bg-black/85 border-2 border-dashed border-[#F2913D] pointer-events-none"
          />
        )}

        {/* Placed Form Fill Stamps */}
        {stamps.map((st) => (
          <div
            key={st.id}
            style={{
              left: `${st.x * 100}%`,
              top: `${st.y * 100}%`,
              color: st.color,
              transform: 'translateY(-50%)',
            }}
            className={`absolute px-1 py-0.5 rounded bg-white/80 text-xs sm:text-sm font-semibold pointer-events-none whitespace-nowrap ${
              st.type === 'initials' ? 'italic font-serif' : ''
            }`}
          >
            {st.text}
          </div>
        ))}
      </div>
    </div>
  );
};
