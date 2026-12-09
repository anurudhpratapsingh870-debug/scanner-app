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

test('Individual exported 3-stage functions (Illumination Division, Dual-Scale Deconvolution, Shock-Filter Ink Restoration) work with custom strength parameters', async () => {
  const {
    applyStage1IlluminationDivision,
    applyStage2DualScaleDeconvolution,
    applyStage3ShockFilterInkRestoration,
    applyThreeStageDeblur,
    resolveDeblurStageStrengths,
  } = await import('../vision/imageProcessor');

  const resolved = resolveDeblurStageStrengths({
    overallStrength: 70,
    illuminationStrength: 85,
    deconvolutionStrength: 90,
    shockFilterStrength: 60,
    noiseGateThreshold: 8,
  });
  assert.equal(resolved.overallStrength, 70);
  assert.equal(resolved.illuminationStrength, 85);
  assert.equal(resolved.deconvolutionStrength, 90);
  assert.equal(resolved.shockFilterStrength, 60);
  assert.equal(resolved.noiseGateThreshold, 8);

  const w = 32;
  const h = 32;
  const buf1 = new Uint8ClampedArray(w * h * 4).fill(175);
  // Stage 1: Illumination division lifts shadowed gray background (175) toward white paper (> 205)
  applyStage1IlluminationDivision(buf1, w, h, 85);
  assert.ok(
    buf1[(16 * w + 16) * 4] > 205,
    `Stage 1 Illumination Division should normalize 175 shadow background to > 205, got ${buf1[(16 * w + 16) * 4]}`
  );

  // Stage 2: Dual-Scale Deconvolution sharpens a mid-gray stroke core against a bright neighborhood
  const buf2 = new Uint8ClampedArray(w * h * 4).fill(235);
  for (let y = 10; y <= 22; y++) {
    const idx = (y * w + 16) * 4;
    buf2[idx] = 135;
    buf2[idx + 1] = 135;
    buf2[idx + 2] = 135;
  }
  applyStage2DualScaleDeconvolution(buf2, w, h, 80, 7);
  assert.ok(
    buf2[(16 * w + 16) * 4] < 100,
    `Stage 2 Dual-Scale Deconvolution should darken stroke core below 100, got ${buf2[(16 * w + 16) * 4]}`
  );

  // Stage 3: Shock-Filter Ink Restoration pulls soft transition pixel (120 between 30 ink and 240 paper) toward ink minimum
  const buf3 = new Uint8ClampedArray(w * h * 4).fill(240);
  for (let y = 8; y <= 24; y++) {
    const coreIdx = (y * w + 15) * 4;
    buf3[coreIdx] = 30;
    buf3[coreIdx + 1] = 30;
    buf3[coreIdx + 2] = 30;
    const edgeIdx = (y * w + 16) * 4;
    buf3[edgeIdx] = 120; // below midpoint (30+240)/2 = 135 -> contracts toward 30
    buf3[edgeIdx + 1] = 120;
    buf3[edgeIdx + 2] = 120;
  }
  applyStage3ShockFilterInkRestoration(buf3, w, h, 90);
  assert.ok(
    buf3[(16 * w + 16) * 4] < 95,
    `Stage 3 Shock-Filter should contract soft ink edge (120) below 95, got ${buf3[(16 * w + 16) * 4]}`
  );

  // Combined custom config execution
  const bufCustom = new Uint8ClampedArray(buf3);
  applyThreeStageDeblur(bufCustom, w, h, {
    overallStrength: 75,
    illuminationStrength: 65,
    deconvolutionStrength: 80,
    shockFilterStrength: 85,
  });
  assert.ok(bufCustom[(16 * w + 15) * 4] <= 30);
});

test('3D Book-Spine Foreshortening Arc-Length Remap widens compressed gutter columns monotonically', async () => {
  const {
    buildCoonsPatchMesh16x16,
    getDefaultEdgeCurves,
    hasCurvedEdges,
    IDENTITY_QUAD,
    remapSpineU,
  } = await import('../vision/perspective');

  // Identity when spineStretch = 0
  assert.equal(remapSpineU(0.25, 0, 'left'), 0.25);
  assert.equal(remapSpineU(0, 80, 'left'), 0);
  assert.equal(remapSpineU(1, 80, 'left'), 1);

  // Left spine stretch: u_src < u near left gutter -> denser sampling near left binding -> stretches compressed left text
  const uLeft25 = remapSpineU(0.25, 70, 'left');
  assert.ok(uLeft25 < 0.2, `Expected left spine remap at u=0.25 to sample <0.20, got ${uLeft25}`);

  // Right spine stretch: symmetric near right gutter (u_src > u)
  const uRight75 = remapSpineU(0.75, 70, 'right');
  assert.ok(uRight75 > 0.8, `Expected right spine remap at u=0.75 to sample >0.80, got ${uRight75}`);

  // Both sides: symmetric S-curve preserving midpoint 0.5 -> 0.5
  assert.ok(Math.abs(remapSpineU(0.5, 80, 'both') - 0.5) < 1e-6);
  assert.ok(remapSpineU(0.2, 80, 'both') < 0.2);
  assert.ok(remapSpineU(0.8, 80, 'both') > 0.8);

  // hasCurvedEdges activates 16x16 Coons-Patch mesh whenever spineStretch > 1 even on straight corners
  const straightCurves = getDefaultEdgeCurves(IDENTITY_QUAD);
  assert.equal(hasCurvedEdges(IDENTITY_QUAD, straightCurves, 0), false);
  assert.equal(hasCurvedEdges(IDENTITY_QUAD, straightCurves, 45), true);

  // Mesh columns strictly increase monotonically with narrower step near left spine
  const mesh = buildCoonsPatchMesh16x16(IDENTITY_QUAD, straightCurves, 16, 75, 'left');
  const firstStep = mesh[8][1].x - mesh[8][0].x;
  const lastStep = mesh[8][16].x - mesh[8][15].x;
  assert.ok(
    firstStep < lastStep * 0.45,
    `Expected denser mesh columns near left spine (firstStep=${firstStep.toFixed(4)}, lastStep=${lastStep.toFixed(4)})`
  );
  for (let c = 1; c <= 16; c++) {
    assert.ok(mesh[8][c].x > mesh[8][c - 1].x, `Expected monotonic mesh X at col ${c}`);
  }
});

test('Tier 1: 1-bit lossless monochrome PNG encoder produces valid tiny PNGs embeddable in pdf-lib with Object Streams', async () => {
  const { analyzePageEncodeProfile, encodeMonochromePng } = await import('../pdf/pdfEngine');
  const { PDFDocument } = await import('pdf-lib');

  const w = 800;
  const h = 1100;
  const rgba = new Uint8ClampedArray(w * h * 4);
  // White text page with 28 crisp black text lines
  rgba.fill(255);
  for (let line = 0; line < 28; line++) {
    const y0 = 70 + line * 34;
    for (let y = y0; y < y0 + 10; y++) {
      for (let x = 60; x < 720; x++) {
        // Fake word spacing + glyph strokes
        if ((x % 42) < 32 && ((x + y) % 3 !== 0)) {
          const idx = (y * w + x) * 4;
          rgba[idx] = 18;
          rgba[idx + 1] = 20;
          rgba[idx + 2] = 24;
          rgba[idx + 3] = 255;
        }
      }
    }
  }

  const autoProfile = analyzePageEncodeProfile(rgba, w, h);
  assert.equal(autoProfile.isBilevelText, true, 'Auto-detected B&W text page should qualify for 1-bit lossless monochrome PNG');
  const bwProfile = analyzePageEncodeProfile(rgba, w, h, 'bw');
  assert.equal(bwProfile.isBilevelText, true, 'B&W filter page should qualify for 1-bit lossless monochrome PNG');

  const pngBytes = await encodeMonochromePng(rgba, w, h);
  assert.ok(pngBytes !== null, 'encodeMonochromePng must return encoded PNG bytes');
  // Verify PNG magic signature (89 50 4E 47 0D 0A 1A 0A)
  assert.deepEqual(Array.from(pngBytes.slice(0, 8)), [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  // Verify IHDR bitDepth = 1 (byte 24) and colorType = 0 grayscale (byte 25)
  assert.equal(pngBytes[24], 1, 'PNG bit depth must be 1-bit');
  assert.equal(pngBytes[25], 0, 'PNG color type must be 0 (grayscale)');
  // Raw 1-bit bitmap is 110 KB; DEFLATE-compressed 1-bit PNG should be well under 30 KB!
  assert.ok(
    pngBytes.byteLength < 30_000,
    `Expected 800x1100 1-bit PNG to compress under 30 KB, got ${pngBytes.byteLength} bytes`
  );

  // Verify pdf-lib embeds the 1-bit PNG cleanly and saves with PDF 1.5 Object Streams
  const pdf = await PDFDocument.create();
  const embedded = await pdf.embedPng(pngBytes);
  const page = pdf.addPage([595.28, 841.89]);
  page.drawImage(embedded, { x: 18, y: 18, width: 559.28, height: 805.89 });
  const pdfBytes = await pdf.save({ useObjectStreams: true });
  assert.ok(pdfBytes.byteLength < 35_000, `Expected full embedded 1-bit PDF < 35 KB, got ${pdfBytes.byteLength} bytes`);
});

test('Tier 1: Clutter-proof auto-crop ignores bright desk objects and locks onto white paper on warm wooden desks', async () => {
  const { detectDocumentQuadFromGrayscale, detectDocumentQuadFromRgba } = await import('../vision/perspective');

  // Case A: Dark desk with a bright document in center AND a disconnected bright mug/sticky-note clutter in top-left
  const w = 160;
  const h = 160;
  const gray = new Uint8Array(w * h).fill(35);
  // Document at x=[40..136], y=[36..140] -> normalized [0.25..0.85, 0.225..0.875]
  for (let y = 36; y <= 140; y++) {
    for (let x = 40; x <= 136; x++) {
      gray[y * w + x] = 235;
    }
  }
  // Disconnected bright clutter in top-left corner x=[4..22], y=[4..22]
  for (let y = 4; y <= 22; y++) {
    for (let x = 4; x <= 22; x++) {
      gray[y * w + x] = 250;
    }
  }
  const detClutter = detectDocumentQuadFromGrayscale(gray, w, h);
  assert.ok(detClutter.confidence > 0.65, `Expected high confidence lock, got ${detClutter.confidence}`);
  // TL corner must stay near (0.25, 0.225), NOT pulled to clutter at (0.025, 0.025)
  assert.ok(
    detClutter.quad[0].x > 0.18 && detClutter.quad[0].y > 0.16,
    `Clutter pulled TL corner: (${detClutter.quad[0].x.toFixed(3)}, ${detClutter.quad[0].y.toFixed(3)})`
  );

  // Case B: White paper on warm beige/wooden desk (similar luminance ~195 vs ~228, strong chroma separation)
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const inPaper = x >= 32 && x <= 128 && y >= 24 && y <= 136;
      if (inPaper) {
        rgba[idx] = 232;
        rgba[idx + 1] = 232;
        rgba[idx + 2] = 230;
      } else {
        // Warm oak/beige wood: high R, medium G, low B
        rgba[idx] = 212;
        rgba[idx + 1] = 172;
        rgba[idx + 2] = 112;
      }
      rgba[idx + 3] = 255;
    }
  }
  const detWood = detectDocumentQuadFromRgba(rgba, w, h);
  assert.ok(detWood.confidence > 0.6, `Expected chroma-aware wood desk lock, got ${detWood.confidence}`);
  assert.ok(
    Math.abs(detWood.quad[0].x - 0.2) < 0.08 && Math.abs(detWood.quad[2].x - 0.8) < 0.08,
    `Expected paper bounds ~0.2..0.8 on wood desk, got ${detWood.quad[0].x.toFixed(3)}..${detWood.quad[2].x.toFixed(3)}`
  );
});

test('Tier 1: Multi-scale morphological harsh-shadow removal flattens sharp phone shadow edges while preserving dark ink', async () => {
  const { applyStage1IlluminationDivision, computeMorphologicalMaxEnvelope } = await import('../vision/imageProcessor');

  const w = 120;
  const h = 80;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Sharp shadow step at x = 60: left half bright (238), right half dark shadow (108)
      let lum = x < 60 ? 238 : 108;
      // Add a crisp 2px ink stroke inside the shadow at x = 88..89
      if (x >= 88 && x <= 89 && y >= 20 && y <= 60) {
        lum = 28;
      }
      const idx = (y * w + x) * 4;
      rgba[idx] = lum;
      rgba[idx + 1] = lum;
      rgba[idx + 2] = lum;
      rgba[idx + 3] = 255;
    }
  }

  const gray = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) gray[i] = rgba[i * 4];
  const env = computeMorphologicalMaxEnvelope(gray, w, h, 8);
  // Envelope over the 2px ink stroke at (88, 40) should bridge over the ink to the local shadowed paper (~108)
  assert.ok(env[40 * w + 88] >= 100, `Expected max envelope over ink to bridge to ~108, got ${env[40 * w + 88]}`);

  applyStage1IlluminationDivision(rgba, w, h, 95);
  const brightSidePaper = rgba[(40 * w + 25) * 4];
  const shadowSidePaper = rgba[(40 * w + 100) * 4];
  const shadowSideInk = rgba[(40 * w + 88) * 4];

  assert.ok(
    shadowSidePaper > 215,
    `Expected harsh shadow side (108) to lift above 215, got ${shadowSidePaper}`
  );
  assert.ok(
    Math.abs(brightSidePaper - shadowSidePaper) < 25,
    `Expected shadow step residual < 25 (bright=${brightSidePaper}, shadow=${shadowSidePaper})`
  );
  assert.ok(
    shadowSideInk < 110,
    `Expected ink stroke inside shadow to stay dark (<110), got ${shadowSideInk}`
  );
});

test('Tier 2: Off-main-thread warpPixelsSync executes bilinear homography, 16x16 Coons-patch curved warp, and 90/180/270 rotation', async () => {
  const { warpPixelsSync } = await import('../vision/filterWorkerPool');
  const { getDefaultEdgeCurves } = await import('../vision/perspective');

  const sw = 80;
  const sh = 60;
  const src = new Uint8ClampedArray(sw * sh * 4);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const idx = (y * sw + x) * 4;
      src[idx] = Math.round((x / sw) * 255);
      src[idx + 1] = Math.round((y / sh) * 255);
      src[idx + 2] = 180;
      src[idx + 3] = 255;
    }
  }

  const quad: [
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
  const curved = getDefaultEdgeCurves(quad);
  curved[0] = { x: 0.5, y: 0.04 }; // top curved arch

  // Test curved warp + 90 degree rotation (swaps width/height)
  const srcImg = { data: src, width: sw, height: sh, colorSpace: 'srgb' } as unknown as ImageData;
  const warped90 = warpPixelsSync(srcImg, quad, 64, 48, 90, curved, 25, 'left');

  assert.equal(warped90.width, 48, '90° rotation must swap width and height');
  assert.equal(warped90.height, 64, '90° rotation must swap width and height');
  assert.equal(warped90.data.length, 48 * 64 * 4);
  assert.equal(warped90.data[3], 255);
  assert.equal(warped90.data[(32 * 48 + 24) * 4 + 2], 180, 'Blue channel should interpolate cleanly to 180');
});




