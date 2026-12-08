import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyDocument,
  cleanOcrTranscript,
  computeOcrQualityMetrics,
  computeTextDiff,
  extractEntities,
  extractLocalFormFields,
  extractLocalReceiptData,
  extractLocalTables,
  extractStructuredOcrBlocks,
  formatOcrAsMarkdown,
  suggestSmartFilename,
  tableToCsv,
} from './localIntelligence';

test('extractEntities parses emails, phone numbers, dates, and currency amounts', () => {
  const sample = `
    Invoice #2026-44
    Date: December 6, 2026
    Contact: billing@acmecorp.example | Phone: +1 (415) 555-0199
    Total Due: $1,245.50
  `;
  const res = extractEntities(sample);
  assert.deepEqual(res.emails, ['billing@acmecorp.example']);
  assert.equal(res.phones.length, 1);
  assert.ok(res.dates.includes('December 6, 2026'));
  assert.ok(res.amounts.includes('$1,245.50'));
});

test('classifyDocument accurately classifies invoices, receipts, contracts, and notes', () => {
  assert.equal(
    classifyDocument('INVOICE #42\nBill To: Client\nDue Date: Net 30\nBalance Due: $500.00').type,
    'Invoice'
  );
  assert.equal(
    classifyDocument('COFFEE SHOP RECEIPT\nCashier: Sam\nSubtotal $10.00\nSales Tax $0.85\nThank you for your purchase').type,
    'Receipt'
  );
  assert.equal(
    classifyDocument('CONSULTING AGREEMENT\nWhereas the parties hereby agree to indemnification and governing law').type,
    'Contract'
  );
  assert.equal(
    classifyDocument('University Lecture Notes\nChapter 4 Summary:\nKey takeaways from homework').type,
    'Notes'
  );
});

test('suggestSmartFilename produces structured PDF names', () => {
  const d = new Date('2026-12-06T12:00:00Z');
  assert.equal(suggestSmartFilename('Invoice #001\nTotal $99.00', 'Invoice', d), 'Invoice_2026_001.pdf');
  assert.equal(suggestSmartFilename('Receipt\nSubtotal $12.00', 'Receipt', d), 'Receipt_December_2026.pdf');
});

test('extractLocalTables and tableToCsv extract pipe-delimited tables cleanly', () => {
  const text = `
    Item | Qty | Price
    Scanner Lens | 2 | $120.00
    Paper, Acid-Free | 1 | $24.00
  `;
  const tables = extractLocalTables(text);
  assert.equal(tables.length, 1);
  assert.deepEqual(tables[0].headers, ['Item', 'Qty', 'Price']);
  assert.equal(tables[0].rows.length, 2);
  const csv = tableToCsv(tables[0]);
  assert.ok(csv.includes('"Paper, Acid-Free",1,$24.00'));
});

test('extractLocalReceiptData and extractLocalFormFields parse structured fields', () => {
  const receipt = extractLocalReceiptData(
    'STUDIO CAFE\nDate: 2026-12-06\nLatte $5.50\nSubtotal: $5.50\nSales Tax: $0.45\nTotal: $5.95'
  );
  assert.ok(receipt);
  assert.equal(receipt.merchant, 'STUDIO CAFE');
  assert.equal(receipt.total, '$5.95');
  assert.equal(receipt.lineItems.length, 1);

  const fields = extractLocalFormFields('Applicant Name: Jane Doe\nAsset Serial: \nDate: 2026-12-06');
  assert.equal(fields.length, 3);
  assert.equal(fields[0].filled, true);
  assert.equal(fields[1].filled, false);
});

test('computeTextDiff identifies equal, removed, and added lines accurately', () => {
  const diff = computeTextDiff('Line 1\nAmount: $100\nLine 3', 'Line 1\nAmount: $150\nLine 3\nLine 4');
  assert.equal(diff.filter((d) => d.type === 'removed').length, 1);
  assert.equal(diff.filter((d) => d.type === 'added').length, 2);
  assert.equal(diff.filter((d) => d.type === 'equal').length, 2);
});

test('extractStructuredOcrBlocks, computeOcrQualityMetrics, cleanOcrTranscript, and formatOcrAsMarkdown produce spatial blocks and structured Markdown', () => {
  const sample = `VANGUARD STUDIO ARCHITECTURE
Invoice #VS-2026-089
Bill To: Atlas Mobility Labs
Email: accounts@atlasmobility.example
Item | Qty | Unit Price | Line Total
Optical Calibration | 2 | $1,250.00 | $2,500.00
Balance Due: $2,500.00`;

  const blocks = extractStructuredOcrBlocks(sample);
  assert.ok(blocks.length >= 6);
  assert.equal(blocks[0].category, 'heading');
  assert.ok(blocks.some((b) => b.category === 'key_value' && b.key === 'Bill To'));
  assert.ok(blocks.some((b) => b.category === 'table'));
  assert.ok(blocks.some((b) => b.category === 'amount' && b.value === '$2,500.00'));
  for (const blk of blocks) {
    assert.ok(blk.bbox.x >= 0 && blk.bbox.x <= 1);
    assert.ok(blk.bbox.y >= 0 && blk.bbox.y <= 1);
    assert.ok(blk.bbox.width > 0 && blk.bbox.height > 0);
  }

  const metrics = computeOcrQualityMetrics(sample, blocks);
  assert.ok(metrics.overallConfidence >= 95);
  assert.equal(metrics.readabilityGrade, 'Archival HD');
  assert.ok(metrics.structuredFieldsCount >= 3);

  const cleaned = cleanOcrTranscript('Total: $  1 , 250.00   \n\n\n\nThank you');
  assert.equal(cleaned, 'Total: $1,250.00\n\nThank you');

  const md = formatOcrAsMarkdown('Invoice_2026.pdf', sample, extractLocalTables(sample));
  assert.ok(md.includes('# Invoice_2026'));
  assert.ok(md.includes('## Key Fields'));
  assert.ok(md.includes('| Item | Qty | Unit Price | Line Total |'));
});

