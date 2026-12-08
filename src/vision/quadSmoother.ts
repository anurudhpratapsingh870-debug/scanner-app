import type { QuadPoints } from '../types/document';

/**
 * Exponential Moving Average (EMA) corner smoother for real-time camera edge detection.
 * Eliminates high-frequency corner jitter while snapping quickly when the user moves the page.
 */
export class QuadSmoother {
  private current: QuadPoints | null = null;
  private readonly baseAlpha: number;
  private readonly jumpThreshold: number;

  constructor(baseAlpha = 0.32, jumpThreshold = 0.16) {
    this.baseAlpha = Math.max(0.05, Math.min(0.95, baseAlpha));
    this.jumpThreshold = Math.max(0.04, jumpThreshold);
  }

  reset(): void {
    this.current = null;
  }

  update(next: QuadPoints): QuadPoints {
    if (!this.current) {
      this.current = next.map((p) => ({ x: p.x, y: p.y })) as QuadPoints;
      return this.current;
    }

    let maxDelta = 0;
    for (let i = 0; i < 4; i++) {
      const dist = Math.hypot(next[i].x - this.current[i].x, next[i].y - this.current[i].y);
      if (dist > maxDelta) maxDelta = dist;
    }

    // If the user intentionally shifted the document far, snap faster to prevent sluggish lag
    const alpha = maxDelta > this.jumpThreshold ? 0.78 : this.baseAlpha;
    const smoothed = next.map((p, i) => ({
      x: this.current![i].x + (p.x - this.current![i].x) * alpha,
      y: this.current![i].y + (p.y - this.current![i].y) * alpha,
    })) as QuadPoints;

    this.current = smoothed;
    return smoothed;
  }
}
