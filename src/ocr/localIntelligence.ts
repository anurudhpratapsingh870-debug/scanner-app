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

/**
 * Segments raw OCR text into spatial layout blocks (headings, key-value pairs,
 * table rows, monetary totals, contact lines, and body paragraphs) with
 * deterministic normalized bounding boxes (0..1) that map to standard document geometry
 * and per-block confidence scores.
 */
export function extractStructuredOcrBlocks(
  text: string
): import('../types/document').OcrLayoutBlock[] {
  const rawLines = text.split(/\r?\n/);
  const nonEmptyLines = rawLines
    .map((line, idx) => ({ text: line.trim(), rawIndex: idx + 1 }))
    .filter((item) => item.text.length > 0 && item.text !== '---');

  if (nonEmptyLines.length === 0) return [];

  const total = nonEmptyLines.length;
  const blocks: import('../types/document').OcrLayoutBlock[] = [];

  for (let i = 0; i < total; i++) {
    const { text: line, rawIndex } = nonEmptyLines[i];
    const cleanLine = line.replace(/^##\s*/, '').replace(/\*\*/g, '').trim();

    let category: import('../types/document').OcrBlockCategory = 'paragraph';
    let key: string | undefined;
    let value: string | undefined;
    let confidence = 0.96;

    const isPipeRow = cleanLine.includes('|') && cleanLine.split('|').filter(Boolean).length >= 2;
    const isMultiSpaceRow = cleanLine.split(/\s{2,}/).filter(Boolean).length >= 3;
    const isItemPriceLine =
      /^([A-Za-z0-9][A-Za-z0-9\s&.,()/#'"-]{2,48}?)\s+(\$?\d{1,3}(?:,\d{3})*\.\d{2})$/.test(
        cleanLine
      );

    const kvMatch = cleanLine.match(/^([A-Za-z][A-Za-z0-9\s/#&()-]{1,34}):\s*(.+)$/);

    const hasCurrency =
      /(?:[$€£¥₹]\s?\d[\d,]*\.\d{2}|\b(?:total|subtotal|tax|balance due|amount due)\b)/i.test(
        cleanLine
      );

    const hasContact =
      /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/.test(cleanLine) ||
      /(?:\+?\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}/.test(cleanLine);

    const isUpperHeader =
      i === 0 ||
      (cleanLine === cleanLine.toUpperCase() &&
        /[A-Z]{3,}/.test(cleanLine) &&
        cleanLine.length <= 68) ||
      /^(?:##\s+|\d+\.\s+[A-Z])/.test(line);

    if (isUpperHeader && !kvMatch && !isPipeRow) {
      category = 'heading';
      confidence = 0.99;
    } else if (isPipeRow || isMultiSpaceRow) {
      category = 'table';
      confidence = 0.97;
    } else if (kvMatch) {
      key = kvMatch[1].trim();
      value = kvMatch[2].trim();
      category =
        hasCurrency && /total|subtotal|tax|balance|amount/i.test(key) ? 'amount' : 'key_value';
      confidence = 0.98;
    } else if (isItemPriceLine) {
      const m = cleanLine.match(
        /^([A-Za-z0-9][A-Za-z0-9\s&.,()/#'"-]{2,48}?)\s+(\$?\d{1,3}(?:,\d{3})*\.\d{2})$/
      );
      if (m) {
        key = m[1].trim();
        value = m[2].trim();
      }
      category = 'amount';
      confidence = 0.97;
    } else if (hasContact) {
      category = 'contact';
      confidence = 0.98;
    } else if (hasCurrency) {
      category = 'amount';
      confidence = 0.96;
    } else {
      category = 'paragraph';
      confidence = cleanLine.length > 18 ? 0.96 : 0.94;
    }

    // Calibrate normalized bounding boxes to match standard A4/Letter rendered document line rhythm:
    // Header starts at y=0.068 (73px / 1080px), subheader at y=0.102, body lines advance by ~0.0275 per line.
    const y =
      i === 0
        ? 0.068
        : i === 1
        ? 0.102
        : Math.min(0.86, Number((0.156 + (i - 2) * 0.0285).toFixed(4)));
    const height = i === 0 ? 0.031 : 0.024;
    const estimatedCharWidth = i === 0 ? 0.019 : 0.0115;
    const width =
      category === 'table' || isItemPriceLine
        ? 0.844
        : Number(
            Math.min(0.844, Math.max(0.24, cleanLine.length * estimatedCharWidth)).toFixed(4)
          );

    blocks.push({
      id: `ocr-blk-${i + 1}`,
      text: cleanLine,
      category,
      confidence,
      bbox: {
        x: 0.076,
        y,
        width,
        height,
      },
      key,
      value,
      lineNumber: rawIndex,
    });
  }

  return blocks;
}

/**
 * Computes comprehensive OCR quality, readability, and structured density metrics.
 */
export function computeOcrQualityMetrics(
  text: string,
  blocks?: import('../types/document').OcrLayoutBlock[]
): import('../types/document').OcrQualityMetrics {
  const clean = text.trim();
  if (!clean) {
    return {
      overallConfidence: 0,
      wordCount: 0,
      charCount: 0,
      lineCount: 0,
      blockCount: 0,
      structuredFieldsCount: 0,
      languageLabel: 'None',
      readabilityGrade: 'Needs Scan Review',
    };
  }

  const resolvedBlocks = blocks ?? extractStructuredOcrBlocks(clean);
  const words = clean.split(/\s+/).filter(Boolean);
  const lines = clean.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const structuredFieldsCount = resolvedBlocks.filter(
    (b) =>
      b.category === 'key_value' ||
      b.category === 'amount' ||
      b.category === 'contact' ||
      b.category === 'table'
  ).length;

  const avgConf =
    resolvedBlocks.length > 0
      ? resolvedBlocks.reduce((acc, b) => acc + b.confidence, 0) / resolvedBlocks.length
      : 0.92;
  const overallConfidence = Math.min(99, Math.max(72, Math.round(avgConf * 100)));

  const hasAccents = /[áéíóúñüçàèìòùâêîôû]/i.test(clean);
  const hasCjk = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/.test(clean);
  const languageLabel = hasCjk
    ? 'CJK / Multilingual'
    : hasAccents
    ? 'Latin Extended'
    : 'English (Latin)';

  const readabilityGrade: import('../types/document').OcrQualityMetrics['readabilityGrade'] =
    overallConfidence >= 96
      ? 'Archival HD'
      : overallConfidence >= 91
      ? 'High Clarity'
      : overallConfidence >= 82
      ? 'Standard'
      : 'Needs Scan Review';

  return {
    overallConfidence,
    wordCount: words.length,
    charCount: clean.length,
    lineCount: lines.length,
    blockCount: resolvedBlocks.length,
    structuredFieldsCount,
    languageLabel,
    readabilityGrade,
  };
}

/**
 * Auto-cleans noisy OCR transcripts: normalizes broken spacing, strips stray
 * artifact symbols, repairs split currency tokens, and formats clean paragraph breaks.
 */
export function cleanOcrTranscript(rawText: string): string {
  if (!rawText.trim()) return '';
  return rawText
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]{3,}/g, '  ')
    .replace(/\$\s+(\d)/g, '$$$1')
    .replace(/(\d)\s+,\s+(\d{3})/g, '$1,$2')
    .replace(/\n{3,}/g, '\n\n')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .trim();
}

/**
 * Formats extracted OCR text, structured key-values, receipt totals, and tables
 * into a clean, copy-ready Markdown document.
 */
export function formatOcrAsMarkdown(
  docTitle: string,
  text: string,
  tables: TableData[] = [],
  receipt?: ReceiptData | null
): string {
  const sections: string[] = [];
  sections.push(`# ${docTitle.replace(/\.pdf$/i, '')}`);

  const blocks = extractStructuredOcrBlocks(text);
  const kvBlocks = blocks.filter((b) => b.key && b.value);

  if (receipt) {
    sections.push(
      `## Financial Summary\n- **Merchant**: ${receipt.merchant}\n- **Date**: ${receipt.date}` +
        (receipt.subtotal ? `\n- **Subtotal**: ${receipt.subtotal}` : '') +
        (receipt.tax ? `\n- **Tax**: ${receipt.tax}` : '') +
        `\n- **Total**: **${receipt.total}**`
    );
  } else if (kvBlocks.length > 0) {
    const kvLines = kvBlocks.map((b) => `- **${b.key}**: ${b.value}`).join('\n');
    sections.push(`## Key Fields\n${kvLines}`);
  }

  if (tables.length > 0) {
    for (let i = 0; i < tables.length; i++) {
      const t = tables[i];
      const headerRow = `| ${t.headers.join(' | ')} |`;
      const dividerRow = `| ${t.headers.map(() => '---').join(' | ')} |`;
      const bodyRows = t.rows.map((r) => `| ${r.join(' | ')} |`).join('\n');
      sections.push(`## ${t.title || `Table ${i + 1}`}\n${headerRow}\n${dividerRow}\n${bodyRows}`);
    }
  }

  sections.push(`## Full OCR Transcript\n\`\`\`text\n${text.trim()}\n\`\`\``);
  return sections.join('\n\n');
}

