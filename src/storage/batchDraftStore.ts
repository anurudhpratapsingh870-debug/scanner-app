import type { QuadPoints } from '../types/document';

export interface BatchDraftPage {
  id: string;
  originalDataUrl: string;
  quad: QuadPoints;
  capturedAt: number;
}

const STORAGE_KEY = 'nova_scan_batch_draft_v1';

/**
 * Crash-safe batch capture draft persistence.
 * Saves captured scan pages incrementally so an OS kill or browser refresh mid-batch
 * lets the user resume cleanly without losing captured pages.
 */
export function saveBatchDraftPages(pages: BatchDraftPage[]): boolean {
  if (typeof localStorage === 'undefined') return false;
  try {
    if (pages.length === 0) {
      localStorage.removeItem(STORAGE_KEY);
      return true;
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ updatedAt: Date.now(), pages }));
    return true;
  } catch {
    // Storage quota exceeded: keep the most recent pages safely
    try {
      const trimmed = pages.slice(-6);
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ updatedAt: Date.now(), pages: trimmed }));
      return true;
    } catch {
      return false;
    }
  }
}

export function loadBatchDraftPages(): BatchDraftPage[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { pages?: BatchDraftPage[] };
    if (!Array.isArray(parsed.pages)) return [];
    return parsed.pages.filter(
      (p) => p && typeof p.id === 'string' && typeof p.originalDataUrl === 'string' && Array.isArray(p.quad)
    );
  } catch {
    return [];
  }
}

export function clearBatchDraftPages(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}
