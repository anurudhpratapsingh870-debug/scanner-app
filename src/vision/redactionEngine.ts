import { loadImageElement } from './imageProcessor';

export interface RedactionBox {
  id: string;
  /** Normalized 0..1 coordinates relative to page image */
  x: number;
  y: number;
  width: number;
  height: number;
}

export type FormStampType = 'text' | 'date' | 'checkmark' | 'cross' | 'initials';

export interface FormFillStamp {
  id: string;
  type: FormStampType;
  /** Normalized 0..1 center coordinates */
  x: number;
  y: number;
  text: string;
  color: string;
  fontSizeRatio?: number;
}

export interface DetectedPiiMatch {
  category: 'SSN / Tax ID' | 'Payment Card' | 'Email Address' | 'Phone Number' | 'Aadhaar / National ID';
  value: string;
}

/**
 * Pure scanner for sensitive PII patterns in extracted OCR text so users can
 * review & permanently scrub them from searchable PDF text layers.
 */
export function detectSensitivePii(ocrText: string): DetectedPiiMatch[] {
  const matches: DetectedPiiMatch[] = [];
  const seen = new Set<string>();

  const push = (category: DetectedPiiMatch['category'], value: string) => {
    const key = `${category}:${value}`;
    if (!seen.has(key)) {
      seen.add(key);
      matches.push({ category, value });
    }
  };

  const patterns: Array<{ category: DetectedPiiMatch['category']; regex: RegExp }> = [
    { category: 'SSN / Tax ID', regex: /\b\d{3}-\d{2}-\d{4}\b/g },
    { category: 'Payment Card', regex: /\b(?:\d{4}[-\s]?){3}\d{4}\b/g },
    { category: 'Aadhaar / National ID', regex: /\b\d{4}\s\d{4}\s\d{4}\b/g },
    { category: 'Email Address', regex: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi },
    { category: 'Phone Number', regex: /(?:\+?\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/g },
  ];

  for (const { category, regex } of patterns) {
    let m: RegExpExecArray | null;
    while ((m = regex.exec(ocrText)) !== null) {
      push(category, m[0]);
    }
  }

  return matches;
}

/**
 * Permanently replaces specified sensitive strings (or all detected PII) in OCR text
 * with [REDACTED] so redacted data cannot be copied from searchable PDFs.
 */
export function scrubPiiFromOcrText(ocrText: string, termsToScrub?: string[]): string {
  const targets =
    termsToScrub && termsToScrub.length > 0
      ? termsToScrub
      : detectSensitivePii(ocrText).map((m) => m.value);

  let result = ocrText;
  for (const term of targets) {
    if (!term.trim()) continue;
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    result = result.replace(new RegExp(escaped, 'g'), '[REDACTED]');
  }
  return result;
}

/**
 * Permanently rasterizes opaque black PII redaction bars and Form Fill stamps
 * directly into the page bitmap (cannot be peeled off or uncovered in exported PDFs).
 */
export async function burnRedactionsAndStampsIntoImage(
  pageDataUrl: string,
  redactionBoxes: RedactionBox[],
  formStamps: FormFillStamp[]
): Promise<{ dataUrl: string; width: number; height: number }> {
  const img = await loadImageElement(pageDataUrl);
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');

  ctx.drawImage(img, 0, 0, w, h);

  // 1. Permanently burn solid opaque #000000 redaction boxes into pixels
  ctx.fillStyle = '#000000';
  for (const box of redactionBoxes) {
    const rx = Math.round(box.x * w);
    const ry = Math.round(box.y * h);
    const rw = Math.max(4, Math.round(box.width * w));
    const rh = Math.max(4, Math.round(box.height * h));
    ctx.fillRect(rx, ry, rw, rh);
  }

  // 2. Permanently burn Form Fill stamps (text, date, checkmark, cross, initials)
  for (const stamp of formStamps) {
    const px = Math.round(stamp.x * w);
    const py = Math.round(stamp.y * h);
    const fontSize = Math.max(18, Math.round((stamp.fontSizeRatio ?? 0.026) * w));
    ctx.save();
    ctx.fillStyle = stamp.color || '#111114';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';

    if (stamp.type === 'checkmark') {
      ctx.font = `700 ${Math.round(fontSize * 1.35)}px system-ui, -apple-system, sans-serif`;
      ctx.fillText('✓', px, py);
    } else if (stamp.type === 'cross') {
      ctx.font = `700 ${Math.round(fontSize * 1.25)}px system-ui, -apple-system, sans-serif`;
      ctx.fillText('✕', px, py);
    } else if (stamp.type === 'initials') {
      ctx.font = `italic 700 ${Math.round(fontSize * 1.2)}px Georgia, serif`;
      ctx.fillText(stamp.text || 'NS', px, py);
    } else {
      ctx.font = `600 ${fontSize}px system-ui, -apple-system, sans-serif`;
      ctx.fillText(stamp.text, px, py);
    }
    ctx.restore();
  }

  return {
    dataUrl: canvas.toDataURL('image/jpeg', 0.94),
    width: w,
    height: h,
  };
}
