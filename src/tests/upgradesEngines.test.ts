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
