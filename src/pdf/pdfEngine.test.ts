import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import { inspectPdfMetadata, mergePdfBytes, parsePageRanges, splitPdfBytes } from './pdfEngine';

test('parsePageRanges parses single pages, ranges, duplicates, and clamps out-of-bounds', () => {
  assert.deepEqual(parsePageRanges('1-3, 5, 2, 99', 6), [0, 1, 2, 4]);
  assert.deepEqual(parsePageRanges('4-2', 5), [1, 2, 3]);
  assert.deepEqual(parsePageRanges('', 5), []);
});

test('mergePdfBytes, splitPdfBytes, and inspectPdfMetadata operate on real PDF binaries', async () => {
  const docA = await PDFDocument.create();
  docA.setTitle('Doc A');
  docA.addPage([595, 842]);
  docA.addPage([595, 842]);
  const bytesA = await docA.save();

  const docB = await PDFDocument.create();
  docB.setTitle('Doc B');
  docB.addPage([612, 792]);
  const bytesB = await docB.save();

  const merged = await mergePdfBytes([bytesA, bytesB]);
  const meta = await inspectPdfMetadata(merged);
  assert.equal(meta.pageCount, 3);
  assert.equal(meta.pageSizes[2].widthPt, 612);

  const split = await splitPdfBytes(merged, [0, 2]);
  const splitMeta = await inspectPdfMetadata(split);
  assert.equal(splitMeta.pageCount, 2);
});
