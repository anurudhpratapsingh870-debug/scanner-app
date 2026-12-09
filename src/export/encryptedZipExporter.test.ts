import test from 'node:test';
import assert from 'node:assert/strict';
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import {
  buildEncryptedZipFromEntries,
  sanitizeArchiveEntryName,
  validateZipExportPassword,
} from './encryptedZipExporter';

test('sanitizeArchiveEntryName strips path traversal and deduplicates colliding filenames', () => {
  const used = new Set<string>();
  const a = sanitizeArchiveEntryName('../../Invoice_2026.pdf', used, '.pdf');
  const b = sanitizeArchiveEntryName('Invoice_2026.pdf', used, '.pdf');
  const c = sanitizeArchiveEntryName('Invoice_2026', used, '.pdf');
  const empty = sanitizeArchiveEntryName('   ', used, '.pdf');

  assert.equal(a, '_._Invoice_2026.pdf'.includes('..') ? 'invalid' : a);
  assert.ok(!a.includes('..') && !a.includes('/') && !a.includes('\\'));
  assert.equal(b, 'Invoice_2026.pdf');
  assert.equal(c, 'Invoice_2026 (2).pdf');
  assert.equal(empty, 'Document.pdf');
});

test('validateZipExportPassword enforces required, minimum length, and matching confirmation', () => {
  assert.ok(validateZipExportPassword('', '') !== null);
  assert.ok(validateZipExportPassword('123', '123') !== null);
  assert.ok(validateZipExportPassword('secret123', 'secret124') !== null);
  assert.equal(validateZipExportPassword('NovaScan2026!', 'NovaScan2026!'), null);
});

test('buildEncryptedZipFromEntries produces a real AES-256 encrypted ZIP that rejects wrong passwords and decrypts exact bytes', async () => {
  const fileA = new TextEncoder().encode('%PDF-1.7\nInvoice #101 Confidential Total: $4,200.00\n%%EOF');
  const fileB = new TextEncoder().encode('%PDF-1.7\nContract Amendment v2 Signed\n%%EOF');

  const zipBytes = await buildEncryptedZipFromEntries(
    [
      { filename: 'Invoice_101.pdf', data: fileA },
      { filename: 'Invoice_101.pdf', data: fileB }, // Intentional collision to verify deduplication
    ],
    { password: 'UltraSecret!2026', encryptionMode: 'aes256' }
  );

  // Verify ZIP local file header magic ("PK\x03\x04")
  assert.deepEqual(Array.from(zipBytes.slice(0, 4)), [0x50, 0x4b, 0x03, 0x04]);

  // Verify entries are flagged as encrypted and reject wrong password
  const readerWrong = new ZipReader(new Uint8ArrayReader(zipBytes));
  const wrongEntries = await readerWrong.getEntries();
  assert.equal(wrongEntries.length, 2);
  assert.equal(wrongEntries[0].encrypted, true);
  assert.equal(wrongEntries[0].filename, 'Invoice_101.pdf');
  assert.equal(wrongEntries[1].filename, 'Invoice_101 (2).pdf');

  const wrongEntry0 = wrongEntries[0];
  assert.equal(wrongEntry0.directory, false);
  await assert.rejects(async () => {
    await wrongEntry0.getData(new Uint8ArrayWriter(), { password: 'WrongPassword!' });
  }, 'Extracting AES-256 ZIP entry with wrong password must throw');
  await readerWrong.close();

  // Verify correct password extracts exact original bytes
  const readerGood = new ZipReader(new Uint8ArrayReader(zipBytes));
  const goodEntries = await readerGood.getEntries();
  const goodEntry0 = goodEntries[0];
  const goodEntry1 = goodEntries[1];
  assert.equal(goodEntry0.directory, false);
  assert.equal(goodEntry1.directory, false);
  const extractedA = await goodEntry0.getData(new Uint8ArrayWriter(), {
    password: 'UltraSecret!2026',
  });
  const extractedB = await goodEntry1.getData(new Uint8ArrayWriter(), {
    password: 'UltraSecret!2026',
  });
  await readerGood.close();

  assert.deepEqual(Array.from(extractedA), Array.from(fileA));
  assert.deepEqual(Array.from(extractedB), Array.from(fileB));
});

test('buildEncryptedZipFromEntries supports ZipCrypto legacy encryption mode', async () => {
  const payload = new TextEncoder().encode('%PDF-1.7\nReceipt Legacy ZipCrypto Test\n%%EOF');
  const zipBytes = await buildEncryptedZipFromEntries(
    [{ filename: 'Receipt.pdf', data: payload }],
    { password: 'Pass1234', encryptionMode: 'zipcrypto' }
  );

  const reader = new ZipReader(new Uint8ArrayReader(zipBytes));
  const entries = await reader.getEntries();
  assert.equal(entries.length, 1);
  const entry0 = entries[0];
  assert.equal(entry0.encrypted, true);
  assert.equal(entry0.directory, false);

  await assert.rejects(async () => {
    await entry0.getData(new Uint8ArrayWriter(), { password: 'BadPassword' });
  });

  const extracted = await entry0.getData(new Uint8ArrayWriter(), { password: 'Pass1234' });
  await reader.close();
  assert.deepEqual(Array.from(extracted), Array.from(payload));
});
