import type {
  ColorTagDefinition,
  DocumentRecord,
  DocumentType,
  SmartFilterId,
} from '../types/document';

export type LibraryScope = 'all' | 'favorites' | 'archive' | 'trash' | 'vault';
export type LibrarySortKey = 'date' | 'name' | 'size' | 'type';

export interface SmartFilterOption {
  id: SmartFilterId;
  label: string;
}

export const SMART_FILTER_OPTIONS: SmartFilterOption[] = [
  { id: 'recent_7d', label: 'Last 7 Days' },
  { id: 'large_500kb', label: '> 500 KB' },
  { id: 'untagged', label: 'Untagged' },
  { id: 'has_tables', label: 'Has Tables' },
];

export const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
export const LARGE_DOC_THRESHOLD_BYTES = 500 * 1024;

export interface LibraryFilterCriteria {
  scope: LibraryScope;
  selectedFolder: string;
  selectedCategories: DocumentType[];
  selectedTagIds: string[];
  smartFilters: SmartFilterId[];
  matchingSearchIds: Set<string> | null;
  sortBy: LibrarySortKey;
  customTags: ColorTagDefinition[];
  nowMs?: number;
}

/**
 * Returns the custom ColorTagDefinitions currently assigned to a document.
 */
export function getDocColorTags(
  doc: DocumentRecord,
  customTags: ColorTagDefinition[]
): ColorTagDefinition[] {
  if (!doc.tags || doc.tags.length === 0) return [];
  const lowerTags = new Set(doc.tags.map((t) => t.toLowerCase()));
  return customTags.filter(
    (def) => lowerTags.has(def.id.toLowerCase()) || lowerTags.has(def.label.toLowerCase())
  );
}

/**
 * Checks whether a document matches a specific custom ColorTagDefinition.
 */
export function documentHasColorTag(doc: DocumentRecord, tagDef: ColorTagDefinition): boolean {
  if (!doc.tags || doc.tags.length === 0) return false;
  const idLow = tagDef.id.toLowerCase();
  const labelLow = tagDef.label.toLowerCase();
  return doc.tags.some((t) => {
    const low = t.toLowerCase();
    return low === idLow || low === labelLow;
  });
}

/**
 * Evaluates a single Smart Filter predicate against a document.
 */
export function matchesSmartFilter(
  doc: DocumentRecord,
  filterId: SmartFilterId,
  customTags: ColorTagDefinition[],
  nowMs = Date.now()
): boolean {
  switch (filterId) {
    case 'recent_7d':
      return nowMs - doc.updatedAt <= SEVEN_DAYS_MS;
    case 'large_500kb':
      return doc.sizeBytes >= LARGE_DOC_THRESHOLD_BYTES;
    case 'untagged':
      return getDocColorTags(doc, customTags).length === 0;
    case 'has_tables':
      return (doc.intelligence?.tables?.length ?? 0) > 0;
  }
}

/**
 * Filters documents scoped to the current library tab (All, Starred, Archive, Trash)
 * and selected folder — used as the base pool for computing live category, tag, and smart-filter counts.
 */
export function filterByScopeAndFolder(
  documents: DocumentRecord[],
  scope: LibraryScope,
  selectedFolder: string
): DocumentRecord[] {
  if (scope === 'vault') return [];
  return documents.filter((d) => {
    if (scope === 'trash') return d.trashed;
    if (d.trashed) return false;
    if (scope === 'archive') return d.archived;
    if (d.archived) return false;
    if (scope === 'favorites' && !d.favorite) return false;
    if (selectedFolder !== 'All Folders' && d.folder !== selectedFolder) return false;
    return true;
  });
}

/**
 * Combinable library filter & sort pipeline.
 * - Category filter matches exact docType
 * - Multiple selected color tags require all selected tags (AND semantics) so users can drill down
 * - Multiple selected smart filters require all active smart filters (AND semantics)
 */
export function filterDocuments(
  documents: DocumentRecord[],
  criteria: LibraryFilterCriteria
): DocumentRecord[] {
  const {
    scope,
    selectedFolder,
    selectedCategories,
    selectedTagIds,
    smartFilters,
    matchingSearchIds,
    sortBy,
    customTags,
    nowMs = Date.now(),
  } = criteria;

  if (scope === 'vault') return [];
  const tagMap = new Map(customTags.map((t) => [t.id, t]));
  const base = filterByScopeAndFolder(documents, scope, selectedFolder);

  return base
    .filter((d) => {
      if (selectedCategories.length > 0 && !selectedCategories.includes(d.docType)) return false;
      if (matchingSearchIds !== null && !matchingSearchIds.has(d.id)) return false;

      if (selectedTagIds.length > 0) {
        for (const tagId of selectedTagIds) {
          const def = tagMap.get(tagId);
          if (def) {
            if (!documentHasColorTag(d, def)) return false;
          } else if (!d.tags.some((t) => t.toLowerCase() === tagId.toLowerCase())) {
            return false;
          }
        }
      }

      if (smartFilters.length > 0) {
        for (const sf of smartFilters) {
          if (!matchesSmartFilter(d, sf, customTags, nowMs)) return false;
        }
      }

      return true;
    })
    .sort((a, b) => {
      if (sortBy === 'name') return a.title.localeCompare(b.title);
      if (sortBy === 'size') return b.sizeBytes - a.sizeBytes;
      if (sortBy === 'type') return a.docType.localeCompare(b.docType);
      return b.updatedAt - a.updatedAt;
    });
}

/**
 * Computes live document counts per DocumentType category in the current scope/folder.
 */
export function computeCategoryCounts(
  scopedDocs: DocumentRecord[]
): { category: DocumentType; count: number }[] {
  const map = new Map<DocumentType, number>();
  for (const d of scopedDocs) {
    map.set(d.docType, (map.get(d.docType) ?? 0) + 1);
  }
  return Array.from(map.entries())
    .map(([category, count]) => ({ category, count }))
    .sort((a, b) => b.count - a.count || a.category.localeCompare(b.category));
}

/**
 * Computes live document counts per custom color tag in the current scope/folder.
 */
export function computeTagCounts(
  scopedDocs: DocumentRecord[],
  customTags: ColorTagDefinition[]
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const tag of customTags) {
    counts[tag.id] = 0;
  }
  for (const doc of scopedDocs) {
    for (const tag of customTags) {
      if (documentHasColorTag(doc, tag)) {
        counts[tag.id]++;
      }
    }
  }
  return counts;
}

/**
 * Computes live document counts per SmartFilterId in the current scope/folder.
 */
export function computeSmartFilterCounts(
  scopedDocs: DocumentRecord[],
  customTags: ColorTagDefinition[],
  nowMs = Date.now()
): Record<SmartFilterId, number> {
  const counts: Record<SmartFilterId, number> = {
    recent_7d: 0,
    large_500kb: 0,
    untagged: 0,
    has_tables: 0,
  };
  for (const doc of scopedDocs) {
    for (const opt of SMART_FILTER_OPTIONS) {
      if (matchesSmartFilter(doc, opt.id, customTags, nowMs)) {
        counts[opt.id]++;
      }
    }
  }
  return counts;
}

/**
 * Bounded LRU thumbnail cache so windowed grid/list scrolling and rapid filter switching
 * reuse resolved cover image URLs with O(1) lookups and predictable memory footprint.
 */
export class ThumbnailLruCache {
  private readonly maxEntries: number;
  private readonly cache = new Map<string, string>();

  constructor(maxEntries = 200) {
    this.maxEntries = Math.max(1, maxEntries);
  }

  get(docId: string, revision: number): string | undefined {
    const key = `${docId}:${revision}`;
    const hit = this.cache.get(key);
    if (hit !== undefined) {
      // Promote to MRU
      this.cache.delete(key);
      this.cache.set(key, hit);
    }
    return hit;
  }

  resolve(doc: DocumentRecord): string {
    const hit = this.get(doc.id, doc.updatedAt);
    if (hit !== undefined) return hit;

    const url =
      doc.thumbnailDataUrl ||
      doc.pages[0]?.processedDataUrl ||
      doc.pages[0]?.originalDataUrl ||
      '';
    if (url) {
      const key = `${doc.id}:${doc.updatedAt}`;
      this.cache.set(key, url);
      if (this.cache.size > this.maxEntries) {
        const oldestKey = this.cache.keys().next().value;
        if (oldestKey !== undefined) {
          this.cache.delete(oldestKey);
        }
      }
    }
    return url;
  }

  get size(): number {
    return this.cache.size;
  }

  clear(): void {
    this.cache.clear();
  }
}

export const libraryThumbnailCache = new ThumbnailLruCache(200);
