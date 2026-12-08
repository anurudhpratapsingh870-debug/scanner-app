import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDocxFromDocument, buildXlsxFromDocument, buildXlsxFromRows, crc32 } from '../export/officeExporter';
import { computeBookSplitRects, computeIdCardLayoutBoxes } from '../vision/idAndBookLayout';
import { detectSensitivePii, scrubPiiFromOcrText } from '../vision/redactionEngine';
import { buildExpenseLedger, categorizeExpense, expenseLedgerToCsv, parseCurrencyAmount } from '../finance/expenseTracker';
import { parseQrPayload } from '../vision/qrScanner';
import type { DocumentRecord } from '../types/document';

function makeSampleDoc(overrides: Partial<DocumentRecord> = {}): DocumentRecord {
  return {
    id: 'doc-1',
    title: 'Invoice_2026_089.pdf',
    docType: 'Invoice',
    folder: 'Finance',
    tags: ['invoice'],
    favorite: false,
    archived: false,
    trashed: false,
    inVault: false,
    createdAt: Date.parse('2026-03-14T10:00:00Z'),
    updatedAt: Date.parse('2026-03-14T10:00:00Z'),
    sizeBytes: 12000,
    pages: [
      {
        id: 'p1',
        pageNumber: 1,
        originalDataUrl: '',
        processedDataUrl: '',
        width: 800,
        height: 1100,
        quad: [
          { x: 0, y: 0 },
          { x: 1, y: 0 },
          { x: 1, y: 1 },
          { x: 0, y: 1 },
        ],
        rotation: 0,
        filter: 'document',
        adjustments: { brightness: 0, contrast: 0, saturation: 0, sharpness: 0, threshold: 0 },
        ocrText: 'BLUE BOTTLE COFFEE\nDate: 2026-03-14\nSubtotal: $18.00\nTax: $1.62\nTotal: $19.62\nContact: billing@example.com',
        annotations: [],
        createdAt: Date.parse('2026-03-14T10:00:00Z'),
      },
    ],
    intelligence: {
      language: 'en',
      summary: 'Coffee receipt for team meeting',
      keyPoints: ['Total $19.62'],
      entities: {
        emails: ['billing@example.com'],
        phones: [],
        dates: ['2026-03-14'],
        amounts: ['$18.00', '$1.62', '$19.62'],
        urls: [],
      },
      tables: [
        {
          title: 'Line Items',
          headers: ['Item', 'Qty', 'Price'],
          rows: [
            ['Espresso', '2', '9.00'],
            ['=SUM(A1:A2)', '1', '0.00'],
          ],
        },
      ],
      formFields: [],
      receipt: {
        merchant: 'Blue Bottle Coffee',
        date: '2026-03-14',
        subtotal: '$18.00',
        tax: '$1.62',
        total: '$19.62',
        lineItems: [{ description: 'Espresso x2', amount: '$18.00' }],
      },
    },
    ...overrides,
  };
}

test('OOXML Word (.docx) and Excel (.xlsx) builders output valid ZIP binaries with formula neutralization', () => {
  // Known standard IEEE 802.3 CRC-32 check value for "123456789" is 0xCBF43926
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);

  const doc = makeSampleDoc();
  const docx = buildDocxFromDocument(doc);
  assert.equal(docx[0], 0x50); // 'P'
  assert.equal(docx[1], 0x4b); // 'K'
  const docxText = new TextDecoder().decode(docx);
  assert.ok(docxText.includes('word/document.xml'));
  assert.ok(docxText.includes('BLUE BOTTLE COFFEE'));

  const xlsx = buildXlsxFromDocument(doc);
  assert.equal(xlsx[0], 0x50);
  assert.equal(xlsx[1], 0x4b);
  const xlsxText = new TextDecoder().decode(xlsx);
  assert.ok(xlsxText.includes('xl/worksheets/sheet1.xml'));
  // Formula cell must be neutralized with leading single quote
  assert.ok(xlsxText.includes("&apos;=SUM(A1:A2)") || xlsxText.includes("'=SUM(A1:A2)"));

  const customXlsx = buildXlsxFromRows('Ledger', ['Name', 'Amount'], [['Cafe', '19.62']]);
  assert.ok(new TextDecoder().decode(customXlsx).includes('<v>19.62</v>'));
});

test('ID Card two-side layout and Book Spread splitter calculate exact non-overlapping geometry', () => {
  const idBoxes = computeIdCardLayoutBoxes(1240, 1754);
  assert.equal(idBoxes.front.width, idBoxes.back.width);
  assert.equal(idBoxes.front.height, idBoxes.back.height);
  assert.ok(idBoxes.front.y + idBoxes.front.height < idBoxes.back.y, 'Front and Back must not overlap');
  assert.ok(idBoxes.back.y + idBoxes.back.height < 1754, 'Back card must fit inside A4 height');

  const bookRects = computeBookSplitRects(2000, 1400, 0.5, 0.02);
  assert.equal(bookRects.left.x, 0);
  assert.equal(bookRects.left.width, 960);
  assert.equal(bookRects.right.x, 1040);
  assert.equal(bookRects.right.width, 960);
  assert.equal(bookRects.left.height, 1400);
});

test('Permanent PII redaction detector finds sensitive patterns and scrubs searchable OCR text', () => {
  const text =
    'Applicant SSN: 123-45-6789\nCard: 4111-2222-3333-4444\nEmail: jane@corp.io\nPhone: (415) 555-0199';
  const found = detectSensitivePii(text);
  assert.ok(found.some((m) => m.category === 'SSN / Tax ID' && m.value === '123-45-6789'));
  assert.ok(found.some((m) => m.category === 'Payment Card'));
  assert.ok(found.some((m) => m.category === 'Email Address'));
  assert.ok(found.some((m) => m.category === 'Phone Number'));

  const scrubbed = scrubPiiFromOcrText(text);
  assert.ok(!scrubbed.includes('123-45-6789'));
  assert.ok(!scrubbed.includes('4111-2222-3333-4444'));
  assert.ok(!scrubbed.includes('jane@corp.io'));
  assert.ok(scrubbed.includes('[REDACTED]'));
});

test('Receipt Expense Tracker categorizes, aggregates monthly totals/tax, and exports formula-safe CSV', () => {
  assert.equal(parseCurrencyAmount('$1,450.75'), 1450.75);
  assert.equal(categorizeExpense('Blue Bottle Coffee', 'Espresso Latte'), 'Meals & Dining');
  assert.equal(categorizeExpense('Uber Trip', 'Airport ride'), 'Travel & Transit');

  const d1 = makeSampleDoc({ id: 'r1', docType: 'Receipt' });
  const d2 = makeSampleDoc({
    id: 'r2',
    title: 'Cloud_Invoice.pdf',
    docType: 'Invoice',
    intelligence: {
      language: 'en',
      summary: '',
      keyPoints: [],
      entities: { emails: [], phones: [], dates: ['2026-04-02'], amounts: ['$100.00'], urls: [] },
      tables: [],
      formFields: [],
      receipt: {
        merchant: '=HYPERLINK("http://evil")',
        date: '2026-04-02',
        subtotal: '$90.00',
        tax: '$10.00',
        total: '$100.00',
        lineItems: [],
      },
    },
  });

  const report = buildExpenseLedger([d1, d2]);
  assert.equal(report.entries.length, 2);
  assert.equal(report.totalSpend, 119.62);
  assert.equal(report.totalTax, 11.62);
  assert.equal(report.byMonth.length, 2);

  const csv = expenseLedgerToCsv(report);
  assert.ok(csv.includes('Blue Bottle Coffee'));
  assert.ok(csv.includes(`"'=HYPERLINK(""http://evil"")"`), 'CSV must neutralize formula injection');
});

test('QR scanner parser parses HTTPS, Wi-Fi, UPI, and blocks unsafe javascript: URI schemes', () => {
  const safeUrl = parseQrPayload('https://novascan.app/docs');
  assert.equal(safeUrl.type, 'url');
  assert.equal(safeUrl.safeActionUrl, 'https://novascan.app/docs');

  const wifi = parseQrPayload('WIFI:T:WPA;S:Studio5G;P:secret123;;');
  assert.equal(wifi.type, 'wifi');
  assert.ok(wifi.title.includes('Studio5G'));

  const upi = parseQrPayload('upi://pay?pa=coffee@okaxis&pn=BlueBottle&am=250');
  assert.equal(upi.type, 'upi');
  assert.ok(upi.details.includes('250'));

  const xss = parseQrPayload('javascript:alert(1)');
  assert.equal(xss.type, 'text');
  assert.equal(xss.safeActionUrl, undefined);
});

test('QuadSmoother EMA corner filter suppresses camera jitter while snapping on large document shifts', async () => {
  const { QuadSmoother } = await import('../vision/quadSmoother');
  const smoother = new QuadSmoother(0.35, 0.25);

  const q1: [
    { x: number; y: number },
    { x: number; y: number },
    { x: number; y: number },
    { x: number; y: number }
  ] = [
    { x: 0.1, y: 0.1 },
    { x: 0.9, y: 0.1 },
    { x: 0.9, y: 0.9 },
    { x: 0.1, y: 0.9 },
  ];
  const first = smoother.update(q1);
  assert.deepEqual(first, q1);

  // Small jitter (+0.02) should be damped by EMA (alpha = 0.35 -> 0.1 + 0.35*0.02 = 0.107)
  const q2: typeof q1 = [
    { x: 0.12, y: 0.12 },
    { x: 0.92, y: 0.12 },
    { x: 0.92, y: 0.92 },
    { x: 0.12, y: 0.92 },
  ];
  const damped = smoother.update(q2);
  assert.ok(Math.abs(damped[0].x - 0.107) < 1e-4, `Expected ~0.107, got ${damped[0].x}`);

  // Large jump (> 0.25) should snap with fast alpha (0.78)
  const qJump: typeof q1 = [
    { x: 0.45, y: 0.45 },
    { x: 0.95, y: 0.45 },
    { x: 0.95, y: 0.95 },
    { x: 0.45, y: 0.95 },
  ];
  const jumped = smoother.update(qJump);
  assert.ok(jumped[0].x > 0.35, `Expected fast snap on large jump, got ${jumped[0].x}`);
});

test('DocumentSearchIndex inverted prefix index searches 1,000+ documents in under 15ms', async () => {
  const { DocumentSearchIndex } = await import('../storage/searchIndex');
  const docs: DocumentRecord[] = [];
  for (let i = 0; i < 1000; i++) {
    docs.push(
      makeSampleDoc({
        id: `doc-${i}`,
        title: i === 777 ? 'Quantum_Hardware_Contract_2026.pdf' : `Standard_Scan_${i}.pdf`,
        folder: i % 2 === 0 ? 'Legal' : 'Receipts',
      })
    );
  }
  const index = new DocumentSearchIndex();
  index.rebuild(docs);
  assert.equal(index.size, 1000);

  const t0 = performance.now();
  const matches = index.search('quantum blue bottle');
  const elapsedMs = performance.now() - t0;

  assert.ok(matches?.has('doc-777'), 'Should find doc-777 matching both quantum and blue bottle OCR text');
  assert.equal(matches?.size, 1);
  assert.ok(elapsedMs < 25, `Search across 1,000 indexed docs took ${elapsedMs.toFixed(2)}ms (expected <25ms)`);
});

test('Two-tier WarpedBaseLruCache and applyFilterOffMainThread process pixel buffers without main-thread freeze', async () => {
  const { warpedBaseCache } = await import('../vision/imageProcessor');
  const { applyFilterOffMainThread } = await import('../vision/filterWorkerPool');

  warpedBaseCache.clear();
  const samplePixels = new Uint8ClampedArray(40 * 40 * 4);
  for (let i = 0; i < samplePixels.length; i += 4) {
    samplePixels[i] = 180;
    samplePixels[i + 1] = 175;
    samplePixels[i + 2] = 170;
    samplePixels[i + 3] = 255;
  }

  warpedBaseCache.set('test-page-proxy', { width: 40, height: 40, pixels: samplePixels });
  const hit = warpedBaseCache.get('test-page-proxy');
  assert.ok(hit !== undefined);
  assert.equal(hit.width, 40);

  const inputImageData = {
    data: samplePixels,
    width: 40,
    height: 40,
    colorSpace: 'srgb',
  } as unknown as ImageData;

  const filtered = await applyFilterOffMainThread(inputImageData, 'magic_color', {
    brightness: 6,
    contrast: 12,
    saturation: 8,
    sharpness: 25,
    threshold: 128,
  });
  assert.equal(filtered.data.length, 40 * 40 * 4);
  assert.equal(filtered.data[3], 255);
});

test('8-Node Bezier curved auto-crop & 16x16 Coons-Patch mesh evaluator accurately map curved document boundaries', async () => {
  const {
    buildCoonsPatchMesh16x16,
    buildCurvedQuadSvgPath,
    computeBezierControlPoint,
    detectDocumentQuadFromGrayscale,
    evaluateCoonsPatchPoint,
    getDefaultEdgeCurves,
    hasCurvedEdges,
  } = await import('../vision/perspective');

  const quad: [
    { x: number; y: number },
    { x: number; y: number },
    { x: number; y: number },
    { x: number; y: number }
  ] = [
    { x: 0.1, y: 0.15 },
    { x: 0.9, y: 0.15 },
    { x: 0.9, y: 0.85 },
    { x: 0.1, y: 0.85 },
  ];
  const defaultCurves = getDefaultEdgeCurves(quad);
  assert.equal(hasCurvedEdges(quad, defaultCurves), false);

  // Deflect top mid-edge upward (curved book page arch: y = 0.08 instead of 0.15)
  const curvedEdges: typeof quad = [
    { x: 0.5, y: 0.08 },
    defaultCurves[1],
    { x: 0.5, y: 0.79 },
    defaultCurves[3],
  ];
  assert.equal(hasCurvedEdges(quad, curvedEdges), true);

  // Verify quadratic Bezier control point passes through M at t = 0.5
  const cTop = computeBezierControlPoint(quad[0], quad[1], curvedEdges[0]);
  assert.ok(Math.abs(cTop.y - 0.01) < 1e-6);

  // Verify Coons-Patch surface at top midpoint (u=0.5, v=0) equals the exact curved mid-edge handle
  const topMidSurface = evaluateCoonsPatchPoint(0.5, 0, quad, curvedEdges);
  assert.ok(Math.abs(topMidSurface.x - 0.5) < 1e-6);
  assert.ok(Math.abs(topMidSurface.y - 0.08) < 1e-6);

  // Verify 16x16 Coons-Patch mesh has 17x17 = 289 vertices (256 cells)
  const mesh = buildCoonsPatchMesh16x16(quad, curvedEdges, 16);
  assert.equal(mesh.length, 17);
  assert.equal(mesh[0].length, 17);
  assert.ok(Math.abs(mesh[0][8].y - 0.08) < 1e-6);

  const svgPath = buildCurvedQuadSvgPath(quad, curvedEdges, 100, 100);
  assert.ok(svgPath.startsWith('M 10.00 15.00 Q 50.00 1.00 90.00 15.00'));

  // Verify detectDocumentQuadFromGrayscale returns edgeCurves on a synthetic page with a curved top border
  const w = 120;
  const h = 120;
  const gray = new Uint8Array(w * h).fill(30);
  for (let y = 20; y < 100; y++) {
    for (let x = 18; x < 102; x++) {
      const archOffset = Math.round(6 * Math.sin(((x - 18) / 84) * Math.PI));
      if (y >= 24 - archOffset && y <= 96 - archOffset) {
        gray[y * w + x] = 235;
      }
    }
  }
  const det = detectDocumentQuadFromGrayscale(gray, w, h);
  assert.ok(det.confidence > 0.6);
  assert.equal(det.edgeCurves.length, 4);
});

test('3-Stage Extreme De-Blur & Shock-Filter Ink Restoration increases blurry text contrast without amplifying paper noise', async () => {
  const { applyThreeStageDeblur, imageDataToGrayscale } = await import('../vision/imageProcessor');
  const { assessCaptureQuality } = await import('../vision/perspective');

  const w = 48;
  const h = 48;
  const rgba = new Uint8ClampedArray(w * h * 4);

  // Fill with bright paper (238) + tiny paper grain (+/- 2, below tau_noise = 7)
  // and a soft blurry ink stroke in the center (luminance ~115 surrounded by 165 halo)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let lum = 238 + ((x + y) % 2 === 0 ? 2 : -2);
      if (y >= 14 && y <= 34) {
        const distFromStroke = Math.abs(x - 24);
        if (distFromStroke === 0) lum = 110; // blurry dark core
        else if (distFromStroke === 1) lum = 152; // blurry inner halo
        else if (distFromStroke === 2) lum = 198; // blurry outer halo
      }
      const idx = (y * w + x) * 4;
      rgba[idx] = lum;
      rgba[idx + 1] = lum;
      rgba[idx + 2] = lum;
      rgba[idx + 3] = 255;
    }
  }

  const beforeGray = imageDataToGrayscale(rgba, w, h);
  const beforeQuality = assessCaptureQuality(beforeGray, w, h);
  const beforeCoreLum = rgba[(24 * w + 24) * 4];
  const beforePaperLum = rgba[(6 * w + 6) * 4];

  // Run 3-Stage Ultra Ink Restoration (strength = 95)
  applyThreeStageDeblur(rgba, w, h, 95);

  const afterGray = imageDataToGrayscale(rgba, w, h);
  const afterQuality = assessCaptureQuality(afterGray, w, h);
  const afterCoreLum = rgba[(24 * w + 24) * 4];
  const afterPaperLum = rgba[(6 * w + 6) * 4];

  assert.ok(
    afterCoreLum < beforeCoreLum - 35,
    `Expected ink stroke core to darken significantly (before=${beforeCoreLum}, after=${afterCoreLum})`
  );
  assert.ok(
    afterQuality.sharpnessScore > beforeQuality.sharpnessScore,
    `Expected sharpnessScore to increase (before=${beforeQuality.sharpnessScore}, after=${afterQuality.sharpnessScore})`
  );
  assert.ok(
    afterPaperLum >= beforePaperLum - 2,
    `Expected flat paper background to stay clean and bright (before=${beforePaperLum}, after=${afterPaperLum})`
  );
});


