import test from 'node:test';
import assert from 'node:assert/strict';
import { TextReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js';
import {
  DEFAULT_ADJUSTMENTS,
  DEFAULT_COLOR_TAGS,
  type DocumentRecord,
  type UserSettings,
} from '../types/document';
import {
  computeCategoryCounts,
  computeSmartFilterCounts,
  computeTagCounts,
  filterDocuments,
  getDocColorTags,
  ThumbnailLruCache,
} from './libraryFilters';
import { DEFAULT_SETTINGS } from './documentDb';
import { exportLibraryBackupZip, parseLibraryBackupZip } from './libraryBackup';

const EMPTY_ENTITIES = { emails: [], phones: [], dates: [], amounts: [], urls: [] };

function makeDoc(overrides: Partial<DocumentRecord> = {}): DocumentRecord {
  const now = Date.now();
  return {
    id: overrides.id ?? `doc-${Math.random().toString(36).slice(2, 8)}`,
    title: overrides.title ?? 'Sample.pdf',
    docType: overrides.docType ?? 'Invoice',
    folder: overrides.folder ?? 'Finance',
    tags: overrides.tags ?? [],
    pages: overrides.pages ?? [
      {
        id: 'p1',
        pageNumber: 1,
        originalDataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
        processedDataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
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
        adjustments: { ...DEFAULT_ADJUSTMENTS },
        ocrText: 'Sample OCR text',
        annotations: [],
        createdAt: now,
      },
    ],
    favorite: overrides.favorite ?? false,
    archived: overrides.archived ?? false,
    trashed: overrides.trashed ?? false,
    inVault: false,
    sizeBytes: overrides.sizeBytes ?? 120_000,
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
    intelligence: overrides.intelligence ?? {
      language: 'English',
      entities: { ...EMPTY_ENTITIES },
      tables: [],
      formFields: [],
      analyzedBy: 'local',
    },
    thumbnailDataUrl: overrides.thumbnailDataUrl,
  };
}

test('filterDocuments combines categories, custom color tags, and smart filters accurately', () => {
  const now = Date.now();
  const oldTs = now - 15 * 24 * 60 * 60 * 1000;

  const docs: DocumentRecord[] = [
    makeDoc({
      id: 'd1',
      title: 'Invoice_Recent.pdf',
      docType: 'Invoice',
      tags: ['tax-deductible', 'urgent'],
      sizeBytes: 620_000,
      updatedAt: now - 1000,
      intelligence: {
        language: 'English',
        entities: { ...EMPTY_ENTITIES },
        tables: [{ title: 'Items', headers: ['A'], rows: [['1']] }],
        formFields: [],
        analyzedBy: 'local',
      },
    }),
    makeDoc({
      id: 'd2',
      title: 'Receipt_Old.pdf',
      docType: 'Receipt',
      tags: ['reimbursable', 'tax-deductible'],
      sizeBytes: 95_000,
      updatedAt: oldTs,
    }),
    makeDoc({
      id: 'd3',
      title: 'Notes_Untagged.pdf',
      docType: 'Notes',
      tags: ['study'],
      sizeBytes: 750_000,
      updatedAt: now - 5000,
    }),
  ];

  // Category filter
  const invoices = filterDocuments(docs, {
    scope: 'all',
    selectedFolder: 'All Folders',
    selectedCategories: ['Invoice'],
    selectedTagIds: [],
    smartFilters: [],
    matchingSearchIds: null,
    customTags: DEFAULT_COLOR_TAGS,
    sortBy: 'date',
  });
  assert.deepEqual(
    invoices.map((d) => d.id),
    ['d1']
  );

  // Color tag filter
  const taxDocs = filterDocuments(docs, {
    scope: 'all',
    selectedFolder: 'All Folders',
    selectedCategories: [],
    selectedTagIds: ['tax-deductible'],
    smartFilters: [],
    matchingSearchIds: null,
    customTags: DEFAULT_COLOR_TAGS,
    sortBy: 'date',
  });
  assert.deepEqual(
    taxDocs.map((d) => d.id),
    ['d1', 'd2']
  );

  // Combined Color Tag + Smart Filter (> 500 KB + Last 7 Days + Has Tables)
  const combined = filterDocuments(docs, {
    scope: 'all',
    selectedFolder: 'All Folders',
    selectedCategories: [],
    selectedTagIds: ['tax-deductible'],
    smartFilters: ['recent_7d', 'large_500kb', 'has_tables'],
    matchingSearchIds: null,
    customTags: DEFAULT_COLOR_TAGS,
    sortBy: 'date',
    nowMs: now,
  });
  assert.deepEqual(
    combined.map((d) => d.id),
    ['d1']
  );

  // Untagged smart filter ignores legacy non-color tags like "study"
  const untagged = filterDocuments(docs, {
    scope: 'all',
    selectedFolder: 'All Folders',
    selectedCategories: [],
    selectedTagIds: [],
    smartFilters: ['untagged'],
    matchingSearchIds: null,
    customTags: DEFAULT_COLOR_TAGS,
    sortBy: 'date',
    nowMs: now,
  });
  assert.deepEqual(
    untagged.map((d) => d.id),
    ['d3']
  );

  // Live counts match expectations
  const catCounts = computeCategoryCounts(docs);
  assert.equal(catCounts.length, 3);
  const tagCounts = computeTagCounts(docs, DEFAULT_COLOR_TAGS);
  assert.equal(tagCounts['tax-deductible'], 2);
  assert.equal(tagCounts['urgent'], 1);
  const smartCounts = computeSmartFilterCounts(docs, DEFAULT_COLOR_TAGS, now);
  assert.equal(smartCounts.recent_7d, 2);
  assert.equal(smartCounts.large_500kb, 2);
  assert.equal(smartCounts.untagged, 1);
  assert.equal(smartCounts.has_tables, 1);

  assert.equal(getDocColorTags(docs[0], DEFAULT_COLOR_TAGS).length, 2);
  assert.equal(getDocColorTags(docs[2], DEFAULT_COLOR_TAGS).length, 0);
});

test('ThumbnailLruCache evicts oldest entry when capacity is exceeded', () => {
  const cache = new ThumbnailLruCache(2);
  const d1 = makeDoc({ id: 'a', updatedAt: 1, thumbnailDataUrl: 'data:image/jpeg;base64,AAA' });
  const d2 = makeDoc({ id: 'b', updatedAt: 1, thumbnailDataUrl: 'data:image/jpeg;base64,BBB' });
  const d3 = makeDoc({ id: 'c', updatedAt: 1, thumbnailDataUrl: 'data:image/jpeg;base64,CCC' });

  assert.equal(cache.resolve(d1), 'data:image/jpeg;base64,AAA');
  assert.equal(cache.resolve(d2), 'data:image/jpeg;base64,BBB');
  assert.equal(cache.size, 2);
  // Touch d1 so d2 becomes least-recently used
  cache.resolve(d1);
  cache.resolve(d3);
  assert.equal(cache.size, 2);
  assert.equal(cache.get('b', 1), undefined);
  assert.equal(cache.get('a', 1), 'data:image/jpeg;base64,AAA');
  cache.clear();
  assert.equal(cache.size, 0);
});

test('exportLibraryBackupZip -> parseLibraryBackupZip round-trip preserves docs and rejects invalid archives', async () => {
  const settings: UserSettings = {
    ...DEFAULT_SETTINGS,
    customTags: DEFAULT_COLOR_TAGS,
  };

  const doc = makeDoc({
    id: 'doc-zip-1',
    title: 'Restored_Scan.pdf',
    tags: ['urgent', 'tax-deductible'],
    thumbnailDataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
  });

  const exported = await exportLibraryBackupZip({
    documents: [doc],
    settings,
    signatures: [],
    vaultEntries: [],
  });
  assert.equal(exported.docCount, 1);
  assert.equal(exported.pageCount, 1);
  assert.ok(exported.zipBytes.byteLength > 100);

  const parsed = await parseLibraryBackupZip(exported.zipBytes);
  assert.equal(parsed.documents.length, 1);
  assert.equal(parsed.documents[0].title, 'Restored_Scan.pdf');
  assert.deepEqual(parsed.documents[0].tags, ['urgent', 'tax-deductible']);
  assert.ok(parsed.documents[0].pages[0].processedDataUrl.startsWith('data:image/jpeg;base64,'));
  assert.ok(parsed.documents[0].pages[0].originalDataUrl.startsWith('data:image/jpeg;base64,'));

  // Reject a ZIP missing manifest.json
  const badWriter = new ZipWriter(new Uint8ArrayWriter());
  await badWriter.add('random.txt', new TextReader('hello'));
  const badBytes = await badWriter.close();
  await assert.rejects(() => parseLibraryBackupZip(badBytes), /manifest\.json/i);
});
