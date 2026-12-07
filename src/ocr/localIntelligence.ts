import type {
  DiffLine,
  DocumentType,
  ExtractedEntities,
  FormFieldItem,
  ReceiptData,
  ReceiptLineItem,
  TableData,
} from '../types/document';

export interface SearchMatch {
  pageNumber: number;
  snippet: string;
  index: number;
}

/**
 * Extracts emails, phone numbers, dates, monetary amounts, and URLs offline via deterministic patterns.
 */
export function extractEntities(text: string): ExtractedEntities {
  const unique = (arr: string[]) => Array.from(new Set(arr.map((s) => s.trim()).filter(Boolean)));

  const emails = unique(
    text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) ?? []
  );

  const phones = unique(
    (text.match(/(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)|\d{2,4})[\s.-]\d{3,4}[\s.-]\d{3,4}/g) ?? []).filter(
      (p) => p.replace(/\D/g, '').length >= 10
    )
  );

  const dates = unique(
    text.match(
      /\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2},?\s+\d{4})\b/gi
    ) ?? []
  );

  const amounts = unique(
    text.match(/(?:[$€£¥₹]|USD|EUR|GBP|INR)\s?\d{1,3}(?:,\d{3})*(?:\.\d{2})?/g) ?? []
  );

  const urls = unique(text.match(/https?:\/\/[^\s)>,]+/gi) ?? []);

  return { emails, phones, dates, amounts, urls };
}

/**
 * Classifies a scanned document offline based on structural & lexical cues.
 */
export function classifyDocument(text: string): { type: DocumentType; confidence: number } {
  const lower = text.toLowerCase();
  const scores: Record<DocumentType, number> = {
    Invoice: 0,
    Receipt: 0,
    Contract: 0,
    Notes: 0,
    Form: 0,
    'ID Document': 0,
    'Business Card': 0,
    Certificate: 0,
    General: 0.5,
  };

  const bump = (type: DocumentType, terms: [string, number][]) => {
    for (const [term, weight] of terms) {
      if (lower.includes(term)) scores[type] += weight;
    }
  };

  bump('Invoice', [
    ['invoice', 4],
    ['bill to', 2.5],
    ['invoice #', 3],
    ['invoice no', 3],
    ['due date', 2],
    ['net 30', 2],
    ['balance due', 2.5],
    ['remit payment', 2],
  ]);

  bump('Receipt', [
    ['receipt', 4],
    ['thank you for your purchase', 3],
    ['subtotal', 2],
    ['sales tax', 2],
    ['change due', 2.5],
    ['card ending', 2],
    ['cashier', 2],
    ['pos #', 2],
    ['tip', 1],
  ]);

  bump('Contract', [
    ['agreement', 3],
    ['whereas', 3],
    ['hereby', 2.5],
    ['confidentiality', 2],
    ['indemnification', 3],
    ['governing law', 3],
    ['party of the first', 3],
    ['statement of work', 2.5],
    ['effective date', 2],
  ]);

  bump('Notes', [
    ['lecture', 3],
    ['chapter', 2],
    ['notes', 2.5],
    ['summary:', 1.5],
    ['key takeaways', 2],
    ['homework', 2.5],
    ['university', 2],
    ['agenda', 2],
    ['meeting minutes', 3],
  ]);

  bump('Form', [
    ['application form', 3.5],
    ['please print', 2.5],
    ['check all that apply', 3],
    ['applicant name', 2.5],
    ['signature of applicant', 3],
    ['[ ]', 2],
    ['[x]', 2],
    ['date of birth', 1.5],
  ]);

  bump('ID Document', [
    ['driver license', 4],
    ['passport', 4],
    ['national id', 4],
    ['date of birth', 2.5],
    ['issuing authority', 3],
    ['expires', 1.5],
    ['nationality', 3],
  ]);

  bump('Business Card', [
    ['chief executive', 2],
    ['director of', 2],
    ['founder', 1.5],
    ['direct:', 2],
    ['mobile:', 1.5],
  ]);
  if (text.length > 15 && text.length < 280 && extractEntities(text).emails.length > 0) {
    scores['Business Card'] += 2.5;
  }

  bump('Certificate', [
    ['certificate of', 4.5],
    ['hereby certifies', 3.5],
    ['awarded to', 3],
    ['completion', 2],
    ['accredited', 2],
  ]);

  let bestType: DocumentType = 'General';
  let bestScore = 0.5;
  let totalScore = 0.5;

  for (const [k, v] of Object.entries(scores) as [DocumentType, number][]) {
    if (k !== 'General') totalScore += v;
    if (v > bestScore) {
      bestScore = v;
      bestType = k;
    }
  }

  const confidence = bestType === 'General' ? 0.5 : Math.min(0.98, Number((bestScore / Math.max(bestScore + 1.5, totalScore)).toFixed(2)));
  return { type: bestType, confidence };
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/**
 * Generates clean, human-readable automatic filenames like:
 * Invoice_2026_001.pdf, Receipt_December_2026.pdf, Notes_University.pdf
 */
export function suggestSmartFilename(
  text: string,
  docType: DocumentType,
  referenceDate: Date = new Date()
): string {
  const year = referenceDate.getFullYear();
  const month = MONTHS[referenceDate.getMonth()];
  const cleanToken = (s: string) =>
    s
      .replace(/[^a-zA-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 28);

  if (docType === 'Invoice') {
    const invNumMatch = text.match(/invoice\s*(?:#|no\.?|number)?\s*[:\-]?\s*([A-Z0-9-]{2,14})/i);
    if (invNumMatch?.[1]) {
      const id = cleanToken(invNumMatch[1]);
      return `Invoice_${year}_${id}.pdf`;
    }
    return `Invoice_${year}_001.pdf`;
  }

  if (docType === 'Receipt') {
    const firstLine = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(
        (l) =>
          l.length > 2 &&
          l.length < 36 &&
          !/^(receipt|subtotal|sub-total|total|tax|sales tax|date|cashier|pos)/i.test(l) &&
          !/[$€£¥₹]/.test(l)
      );
    if (firstLine) {
      return `Receipt_${cleanToken(firstLine)}_${month}_${year}.pdf`;
    }
    return `Receipt_${month}_${year}.pdf`;
  }

  if (docType === 'Notes') {
    const topicMatch = text.match(/(?:university|lecture|chapter|course|meeting|project)\s*[:\-]?\s*([A-Za-z0-9 ]{3,24})/i);
    if (topicMatch?.[1]) {
      return `Notes_${cleanToken(topicMatch[1])}.pdf`;
    }
    return `Notes_${month}_${year}.pdf`;
  }

  const prefix = cleanToken(docType);
  return `${prefix}_${month}_${year}.pdf`;
}

/**
 * Parses receipt/invoice fields offline from extracted text.
 */
export function extractLocalReceiptData(text: string): ReceiptData | null {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length < 2) return null;

  const entities = extractEntities(text);
  const merchant =
    lines.find((l) => !/^(invoice|receipt|tax|date|bill|total)/i.test(l) && l.length >= 3 && l.length <= 48) ??
    lines[0];

  const findLabeledAmount = (pattern: RegExp): string | undefined => {
    for (const line of lines) {
      if (pattern.test(line)) {
        const m = line.match(/(?:[$€£¥₹]|USD|EUR)\s?\d{1,3}(?:,\d{3})*(?:\.\d{2})?/);
        if (m) return m[0];
      }
    }
    return undefined;
  };

  const subtotal = findLabeledAmount(/\bsub[\s-]?total\b/i);
  const tax = findLabeledAmount(/\b(?:sales\s*)?(?:tax|vat|gst)\b/i);
  const total =
    findLabeledAmount(/\b(?:grand\s*total|balance\s*due|amount\s*due|total)\b/i) ??
    entities.amounts[entities.amounts.length - 1];

  if (!total) return null;

  const lineItems: ReceiptLineItem[] = [];
  for (const line of lines) {
    if (/\b(subtotal|sub-total|tax|vat|gst|total|balance|amount due|change)\b/i.test(line)) continue;
    const amtMatch = line.match(/((?:[$€£¥₹])\s?\d{1,3}(?:,\d{3})*(?:\.\d{2}))\s*$/);
    if (amtMatch) {
      const desc = line.slice(0, amtMatch.index).replace(/[-–—·.]+$/, '').trim();
      if (desc.length >= 2) {
        lineItems.push({ description: desc, amount: amtMatch[1] });
      }
    }
  }

  return {
    merchant,
    date: entities.dates[0] ?? 'Unspecified',
    subtotal,
    tax,
    total,
    lineItems,
  };
}

/**
 * Detects form key:value fields and identifies whether they are filled or empty.
 */
export function extractLocalFormFields(text: string): FormFieldItem[] {
  const fields: FormFieldItem[] = [];
  const lines = text.split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    const match = line.match(/^([A-Za-z][A-Za-z0-9 /()#-]{2,34}):\s*(.*)$/);
    if (!match) continue;
    const label = match[1].trim();
    const value = match[2].replace(/_+/g, '').trim();
    if (/^(http|https|note|summary)$/i.test(label)) continue;
    fields.push({
      label,
      value,
      filled: value.length > 0 && value !== 'N/A' && value !== '---',
    });
  }
  return fields;
}

/**
 * Detects pipe-delimited or multi-space tabular blocks inside document text.
 */
export function extractLocalTables(text: string): TableData[] {
  const lines = text.split(/\r?\n/);
  const tables: TableData[] = [];
  let currentRows: string[][] = [];

  const splitRow = (line: string): string[] | null => {
    const trimmed = line.trim();
    if (!trimmed || /^[-=|+]+$/.test(trimmed)) return null;
    if (trimmed.includes('|')) {
      const cells = trimmed
        .split('|')
        .map((c) => c.trim())
        .filter((c, i, arr) => !(c === '' && (i === 0 || i === arr.length - 1)));
      return cells.length >= 2 ? cells : null;
    }
    const multiSpace = trimmed.split(/\s{2,}/).map((c) => c.trim()).filter(Boolean);
    return multiSpace.length >= 3 ? multiSpace : null;
  };

  const flush = () => {
    if (currentRows.length >= 2) {
      const colCount = currentRows[0].length;
      const normalized = currentRows.filter((r) => Math.abs(r.length - colCount) <= 1);
      if (normalized.length >= 2) {
        tables.push({
          title: `Extracted Table ${tables.length + 1}`,
          headers: normalized[0],
          rows: normalized.slice(1).map((r) => {
            const copy = [...r];
            while (copy.length < colCount) copy.push('');
            return copy.slice(0, colCount);
          }),
        });
      }
    }
    currentRows = [];
  };

  for (const line of lines) {
    const cells = splitRow(line);
    if (cells) {
      currentRows.push(cells);
    } else if (!/^[-=|+ ]+$/.test(line.trim())) {
      flush();
    }
  }
  flush();

  return tables;
}

/**
 * Serializes a TableData structure into RFC-4180 CSV text.
 */
export function tableToCsv(table: TableData): string {
  const escapeCell = (cell: string) => {
    if (/[",\n\r]/.test(cell)) {
      return `"${cell.replace(/"/g, '""')}"`;
    }
    return cell;
  };
  const lines = [
    table.headers.map(escapeCell).join(','),
    ...table.rows.map((row) => row.map(escapeCell).join(',')),
  ];
  return lines.join('\n');
}

/**
 * Computes an exact LCS line-by-line diff between two document texts for Document Comparison.
 */
export function computeTextDiff(textA: string, textB: string): DiffLine[] {
  const linesA = textA.split(/\r?\n/);
  const linesB = textB.split(/\r?\n/);
  const m = linesA.length;
  const n = linesB.length;

  // Dynamic programming LCS table
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (linesA[i].trim() === linesB[j].trim()) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const result: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (linesA[i].trim() === linesB[j].trim()) {
      result.push({ type: 'equal', text: linesB[j], lineA: i + 1, lineB: j + 1 });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      result.push({ type: 'removed', text: linesA[i], lineA: i + 1 });
      i++;
    } else {
      result.push({ type: 'added', text: linesB[j], lineB: j + 1 });
      j++;
    }
  }
  while (i < m) {
    result.push({ type: 'removed', text: linesA[i], lineA: i + 1 });
    i++;
  }
  while (j < n) {
    result.push({ type: 'added', text: linesB[j], lineB: j + 1 });
    j++;
  }

  return result;
}

/**
 * Searches across document pages and returns contextual snippets.
 */
export function searchInPages(
  pages: { pageNumber: number; ocrText: string }[],
  query: string
): SearchMatch[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const matches: SearchMatch[] = [];
  for (const page of pages) {
    const lower = page.ocrText.toLowerCase();
    let idx = lower.indexOf(q);
    while (idx !== -1) {
      const start = Math.max(0, idx - 36);
      const end = Math.min(page.ocrText.length, idx + q.length + 52);
      const prefix = start > 0 ? '…' : '';
      const suffix = end < page.ocrText.length ? '…' : '';
      matches.push({
        pageNumber: page.pageNumber,
        snippet: `${prefix}${page.ocrText.slice(start, end).replace(/\s+/g, ' ')}${suffix}`,
        index: idx,
      });
      idx = lower.indexOf(q, idx + q.length);
    }
  }
  return matches;
}
