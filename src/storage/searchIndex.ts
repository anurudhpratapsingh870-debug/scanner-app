import type { DocumentRecord } from '../types/document';

/**
 * Fast in-memory inverted prefix index for instant (<5ms) full-text OCR, title,
 * folder, and tag search across large document libraries.
 */
export class DocumentSearchIndex {
  private readonly docTokens = new Map<string, Set<string>>();
  private readonly docHaystack = new Map<string, string>();
  private readonly inverted = new Map<string, Set<string>>();

  get size(): number {
    return this.docTokens.size;
  }

  rebuild(documents: DocumentRecord[]): void {
    this.docTokens.clear();
    this.docHaystack.clear();
    this.inverted.clear();
    for (const doc of documents) {
      this.indexDocument(doc);
    }
  }

  indexDocument(doc: DocumentRecord): void {
    this.removeDocument(doc.id);
    const parts = [
      doc.title,
      doc.docType,
      doc.folder,
      doc.tags.join(' '),
      doc.intelligence.summary,
      ...doc.pages.map((p) => p.ocrText),
    ];
    const haystack = parts.join(' ').toLowerCase();
    this.docHaystack.set(doc.id, haystack);

    const tokens = tokenize(haystack);
    this.docTokens.set(doc.id, tokens);
    for (const token of tokens) {
      let bucket = this.inverted.get(token);
      if (!bucket) {
        bucket = new Set();
        this.inverted.set(token, bucket);
      }
      bucket.add(doc.id);
    }
  }

  removeDocument(docId: string): void {
    const prev = this.docTokens.get(docId);
    if (prev) {
      for (const token of prev) {
        const bucket = this.inverted.get(token);
        if (bucket) {
          bucket.delete(docId);
          if (bucket.size === 0) this.inverted.delete(token);
        }
      }
      this.docTokens.delete(docId);
    }
    this.docHaystack.delete(docId);
  }

  search(rawQuery: string): Set<string> | null {
    const q = rawQuery.trim().toLowerCase();
    if (!q) return null;
    const terms = Array.from(tokenize(q));
    if (terms.length === 0) return null;

    let matchingIds: Set<string> | null = null;
    for (const term of terms) {
      const termHits = new Set<string>();
      for (const [token, ids] of this.inverted.entries()) {
        if (token.startsWith(term) || token.includes(term)) {
          for (const id of ids) termHits.add(id);
        }
      }
      if (matchingIds === null) {
        matchingIds = termHits;
      } else {
        for (const id of matchingIds) {
          if (!termHits.has(id)) matchingIds.delete(id);
        }
      }
      if (matchingIds.size === 0) break;
    }

    // Fallback substring check for punctuation/currency queries like "$1,450"
    if (!matchingIds || matchingIds.size === 0) {
      const fallback = new Set<string>();
      for (const [docId, hay] of this.docHaystack.entries()) {
        if (hay.includes(q)) fallback.add(docId);
      }
      return fallback;
    }
    return matchingIds;
  }
}

export function tokenize(input: string): Set<string> {
  const words = input.toLowerCase().match(/[a-z0-9]{2,}/g);
  return new Set(words ?? []);
}
