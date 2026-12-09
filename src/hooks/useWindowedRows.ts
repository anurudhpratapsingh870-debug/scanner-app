import { useEffect, useRef, useState } from 'react';

interface WindowedRowsOptions {
  totalItems: number;
  columns: number;
  rowHeight: number;
  overscanRows?: number;
  /** Only activate row-windowing once item count exceeds this threshold so small libraries render natively. */
  activationThreshold?: number;
}

export interface WindowedRowsState {
  containerRef: React.RefObject<HTMLDivElement | null>;
  startIndex: number;
  endIndex: number;
  topSpacerPx: number;
  bottomSpacerPx: number;
  isWindowed: boolean;
}

/**
 * Lightweight responsive row-windowing hook for large document grids and lists.
 * Uses window scroll + ResizeObserver so 500+ scanned documents mount only visible rows + overscan
 * while preserving natural page scrolling and keyboard navigation.
 */
export function useWindowedRows({
  totalItems,
  columns,
  rowHeight,
  overscanRows = 2,
  activationThreshold = 24,
}: WindowedRowsOptions): WindowedRowsState {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const safeCols = Math.max(1, columns);
  const isWindowed = totalItems > activationThreshold;

  const [range, setRange] = useState<{ startRow: number; endRow: number }>({
    startRow: 0,
    endRow: Math.ceil(Math.min(totalItems, activationThreshold) / safeCols),
  });

  useEffect(() => {
    const totalRows = Math.ceil(totalItems / safeCols);
    if (!isWindowed) {
      setRange({ startRow: 0, endRow: totalRows });
      return;
    }

    let rafId = 0;

    const recompute = () => {
      rafId = 0;
      const el = containerRef.current;
      if (!el) {
        setRange({ startRow: 0, endRow: Math.min(totalRows, 10) });
        return;
      }

      const rect = el.getBoundingClientRect();
      const viewportH = window.innerHeight || 900;
      const scrolledPastTop = Math.max(0, -rect.top);
      const visibleBottom = Math.max(0, viewportH - rect.top);

      const startRow = Math.max(0, Math.floor(scrolledPastTop / rowHeight) - overscanRows);
      const endRow = Math.min(totalRows, Math.ceil(visibleBottom / rowHeight) + overscanRows);

      setRange((prev) =>
        prev.startRow === startRow && prev.endRow === endRow ? prev : { startRow, endRow }
      );
    };

    const schedule = () => {
      if (rafId !== 0) return;
      rafId = window.requestAnimationFrame(recompute);
    };

    recompute();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule, { passive: true });

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && containerRef.current) {
      ro = new ResizeObserver(schedule);
      ro.observe(containerRef.current);
    }

    return () => {
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      ro?.disconnect();
    };
  }, [isWindowed, totalItems, safeCols, rowHeight, overscanRows]);

  const totalRows = Math.ceil(totalItems / safeCols);
  const clampedStartRow = Math.max(0, Math.min(range.startRow, totalRows));
  const clampedEndRow = Math.max(clampedStartRow, Math.min(range.endRow, totalRows));

  return {
    containerRef,
    startIndex: isWindowed ? clampedStartRow * safeCols : 0,
    endIndex: isWindowed ? Math.min(totalItems, clampedEndRow * safeCols) : totalItems,
    topSpacerPx: isWindowed ? clampedStartRow * rowHeight : 0,
    bottomSpacerPx: isWindowed ? Math.max(0, totalRows - clampedEndRow) * rowHeight : 0,
    isWindowed,
  };
}
