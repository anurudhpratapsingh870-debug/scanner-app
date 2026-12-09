import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { isTallContinuousDocument, toPdfSafeWinAnsiText } from '../pdf/pdfEngine';
import { findOrphanBlobKeys } from '../storage/documentDb';
import { mergeOfflineOcrIntoDocument } from '../ocr/offlineOcrEngine';
import { detectDocumentQuadFromRgba } from '../vision/perspective';
import { applyFingerEdgeRemoval } from '../vision/opticalRecovery';
import { SupersedingJobTracker } from '../vision/filterWorkerPool';
import { stitchRgbaFramesVertically, type RgbaFrame } from '../vision/receiptStitcher';
import {
  DEFAULT_ADJUSTMENTS,
  type DocumentRecord,
  type ScanPage,
} from '../types/document';

function makeStubPage(id: string, width: number, height: number): ScanPage {
  return {
    id,
    pageNumber: 1,
    originalDataUrl: '',
    processedDataUrl: '',
    width,
    height,
    quad: [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ],
    rotation: 0,
    filter: 'document',
    adjustments: { ...DEFAULT_ADJUSTMENTS },
    ocrText: '',
    annotations: [],
    createdAt: 1000,
  };
}

function makeStubDoc(id: string, pages: ScanPage[]): DocumentRecord {
  return {
    id,
    title: 'Test Document',
    docType: 'General',
    folder: 'Inbox',
    tags: [],
    pages,
    favorite: false,
    archived: false,
    trashed: false,
    inVault: false,
    sizeBytes: 1024,
    createdAt: 1000,
    updatedAt: 1000,
    intelligence: {
      language: 'English',
      summary: '',
      keyPoints: [],
      entities: { emails: [], phones: [], dates: [], amounts: [], urls: [] },
      tables: [],
      suggestedFilename: 'Test_Document',
      lastAnalyzedAt: 1000,
      analyzedBy: 'local',
    },
  };
}

describe('Tier 1 — PDF WinAnsi Safety, Tall Roll Detection, Orphan Blobs & Offline OCR Merge', () => {
  it('transliterates ₹, em-dashes, smart quotes and strips non-WinAnsi Unicode cleanly without throwing in pdf-lib', async () => {
    const raw = 'Invoice ₹1,450.00 — “Acme” • नमस्ते مرحبا 中文 🚀 €29.99';
    const safe = toPdfSafeWinAnsiText(raw);
    assert.ok(safe.includes('Rs.1,450.00'), `expected Rs. transliteration, got: ${safe}`);
    assert.ok(safe.includes('-'), `expected dash transliteration, got: ${safe}`);
    assert.ok(safe.includes('"Acme"'), `expected curly quote normalization, got: ${safe}`);
    assert.ok(!/[\u0900-\u097F\u0600-\u06FF\u4E00-\u9FFF]/.test(safe), 'non-WinAnsi scripts should be stripped');

    // Verify pdf-lib Helvetica actually encodes it with zero exceptions
    const pdfDoc = await PDFDocument.create();
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const page = pdfDoc.addPage([400, 400]);
    assert.doesNotThrow(() => {
      page.drawText(safe, { x: 20, y: 200, size: 12, font });
    });
    const bytes = await pdfDoc.save();
    assert.ok(bytes.byteLength > 200);
  });

  it('auto-detects tall stitched long receipts vs regular A4 documents', () => {
    const regularDoc = makeStubDoc('doc-a4', [makeStubPage('p1', 1200, 1600)]);
    const longReceiptDoc = makeStubDoc('doc-roll', [makeStubPage('p2', 480, 1520)]);
    assert.equal(isTallContinuousDocument(regularDoc), false);
    assert.equal(isTallContinuousDocument(longReceiptDoc), true);
  });

  it('identifies orphan page_blob keys from deleted documents and removed pages accurately', () => {
    const activeDocs = [
      makeStubDoc('doc-1', [makeStubPage('p-1', 800, 1000), makeStubPage('p-2', 800, 1000)]),
    ];
    const allKeys = [
      'doc-1:p-1:orig',
      'doc-1:p-1:proc',
      'doc-1:p-2:orig',
      'doc-1:p-2:proc',
      'doc-1:p-deleted:orig',
      'doc-removed:p-9:proc',
    ];
    const orphans = findOrphanBlobKeys(activeDocs, allKeys);
    assert.deepEqual(orphans.sort(), ['doc-1:p-deleted:orig', 'doc-removed:p-9:proc']);
  });

  it('merges offline OCR transcript into DocumentRecord and refreshes local receipt/entity intelligence', () => {
    const doc = makeStubDoc('doc-ocr', [makeStubPage('p1', 800, 1000)]);
    const transcript = [
      'METRO FRESH SUPERMARKET RECEIPT',
      '2026-12-08',
      'ORGANIC OATS   $5.40',
      'ALMOND MILK    $4.20',
      'SUBTOTAL       $9.60',
      'TAX            $0.77',
      'TOTAL PAID     $10.37',
    ].join('\n');
    const updated = mergeOfflineOcrIntoDocument(doc, 0, transcript, 91);
    assert.equal(updated.pages[0].ocrText, transcript);
    assert.equal(updated.docType, 'Receipt');
    assert.equal(updated.intelligence.analyzedBy, 'local');
    assert.ok((updated.intelligence.ocrConfidence ?? 0) >= 70);
    assert.ok(updated.intelligence.receipt?.total?.includes('10.37'));
  });
});

describe('Tier 2 — White-on-White Auto-Crop, White-Balance Skin Recovery & Seam Nudge', () => {
  it('detects white paper on a slightly darker pale white desk via subtle Sobel shadow projection', () => {
    const w = 180;
    const h = 240;
    const rgba = new Uint8ClampedArray(w * h * 4);
    // Pale white desk background RGB(230, 230, 228)
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = 230;
      rgba[i + 1] = 230;
      rgba[i + 2] = 228;
      rgba[i + 3] = 255;
    }
    // White paper sheet [x: 28..152, y: 34..206] with RGB(246, 246, 246) and subtle 2px cast shadow rim (205)
    const x0 = 28;
    const x1 = 152;
    const y0 = 34;
    const y1 = 206;
    for (let y = y0 - 2; y <= y1 + 2; y++) {
      for (let x = x0 - 2; x <= x1 + 2; x++) {
        const p = (y * w + x) * 4;
        const onRim = x < x0 || x > x1 || y < y0 || y > y1;
        const v = onRim ? 202 : 246;
        rgba[p] = v;
        rgba[p + 1] = v;
        rgba[p + 2] = v;
      }
    }

    const res = detectDocumentQuadFromRgba(rgba, w, h);
    const tl = res.quad[0];
    const br = res.quad[2];
    assert.ok(Math.abs(tl.x - x0 / w) < 0.06, `expected tl.x near ${(x0 / w).toFixed(2)}, got ${tl.x.toFixed(2)}`);
    assert.ok(Math.abs(tl.y - y0 / h) < 0.06, `expected tl.y near ${(y0 / h).toFixed(2)}, got ${tl.y.toFixed(2)}`);
    assert.ok(Math.abs(br.x - x1 / w) < 0.06, `expected br.x near ${(x1 / w).toFixed(2)}, got ${br.x.toFixed(2)}`);
    assert.ok(Math.abs(br.y - y1 / h) < 0.06, `expected br.y near ${(y1 / h).toFixed(2)}, got ${br.y.toFixed(2)}`);
  });

  it('removes deep-melanin border thumb under warm tungsten light while preserving interior portrait patch', () => {
    const w = 160;
    const h = 160;
    const rgba = new Uint8ClampedArray(w * h * 4);
    // Warm tungsten-lit paper RGB(236, 212, 174)
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = 236;
      rgba[i + 1] = 212;
      rgba[i + 2] = 174;
      rgba[i + 3] = 255;
    }
    // Deep-melanin thumb intruding on left border (x: 0..22, y: 55..105)
    for (let y = 55; y < 105; y++) {
      for (let x = 0; x < 22; x++) {
        const p = (y * w + x) * 4;
        rgba[p] = 88;
        rgba[p + 1] = 56;
        rgba[p + 2] = 38;
      }
    }
    // Interior skin-toned ID photo patch (x: 68..94, y: 68..94) — MUST remain untouched!
    for (let y = 68; y < 94; y++) {
      for (let x = 68; x < 94; x++) {
        const p = (y * w + x) * 4;
        rgba[p] = 185;
        rgba[p + 1] = 132;
        rgba[p + 2] = 98;
      }
    }

    const cleaned = applyFingerEdgeRemoval(rgba, w, h, 85);

    // Left border thumb center (x=10, y=80) should be inpainted close to warm paper
    const thumbIdx = (80 * w + 10) * 4;
    assert.ok(cleaned[thumbIdx] > 180, `expected thumb R > 180 after removal, got ${cleaned[thumbIdx]}`);

    // Interior portrait center (x=80, y=80) must be completely untouched
    const innerIdx = (80 * w + 80) * 4;
    assert.equal(cleaned[innerIdx], 185);
    assert.equal(cleaned[innerIdx + 1], 132);
    assert.equal(cleaned[innerIdx + 2], 98);
  });

  it('respects manualOverlapOverrides in stitchRgbaFramesVertically', () => {
    const makeStripeFrame = (w: number, h: number, offsetY: number): RgbaFrame => {
      const rgba = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) {
        const globalY = y + offsetY;
        const isLine = globalY % 18 >= 4 && globalY % 18 <= 7;
        for (let x = 0; x < w; x++) {
          const p = (y * w + x) * 4;
          const v = isLine && x > 14 && x < w - 14 ? 40 : 246;
          rgba[p] = v;
          rgba[p + 1] = v;
          rgba[p + 2] = v;
          rgba[p + 3] = 255;
        }
      }
      return { rgba, width: w, height: h };
    };

    const f1 = makeStripeFrame(120, 140, 0);
    const f2 = makeStripeFrame(120, 140, 100); // 40px true overlap
    const nudged = stitchRgbaFramesVertically([f1, f2], { 0: 52 });
    assert.equal(nudged.seams[0].overlapPx, 52);
    assert.equal(nudged.height, 140 + 140 - 52);
  });
});

describe('Tier 3 — SupersedingJobTracker Stale-Job Cancellation', () => {
  it('cancels older jobs sharing the same jobKey while keeping unrelated keys active', () => {
    const tracker = new SupersedingJobTracker();
    assert.equal(tracker.register(1, 'filter:editor-preview'), null);
    assert.equal(tracker.register(2, 'filter:thumbnail-a'), null);
    assert.equal(tracker.register(3, 'filter:editor-preview'), 1);

    assert.equal(tracker.isCancelled(1), true);
    assert.equal(tracker.isCancelled(2), false);
    assert.equal(tracker.isCancelled(3), false);

    tracker.complete(1, 'filter:editor-preview');
    assert.equal(tracker.isCancelled(1), false);
    // Latest job 3 should still supersede if a job 4 arrives
    assert.equal(tracker.register(4, 'filter:editor-preview'), 3);
    assert.equal(tracker.isCancelled(3), true);
  });
});
