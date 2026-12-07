import type { DocumentRecord } from '../types/document';

export type ExpenseCategory =
  | 'Meals & Dining'
  | 'Travel & Transit'
  | 'Office & Software'
  | 'Supplies & Equipment'
  | 'Utilities & Telecom'
  | 'Professional Services'
  | 'Other';

export interface ExpenseEntry {
  documentId: string;
  documentTitle: string;
  merchant: string;
  date: string;
  monthKey: string; // YYYY-MM
  category: ExpenseCategory;
  currency: string;
  subtotal: number;
  tax: number;
  total: number;
  lineItemCount: number;
}

export interface CategorySummary {
  category: ExpenseCategory;
  total: number;
  tax: number;
  count: number;
  sharePercent: number;
}

export interface MonthlyExpenseSummary {
  monthKey: string;
  total: number;
  tax: number;
  count: number;
}

export interface ExpenseLedgerReport {
  entries: ExpenseEntry[];
  totalSpend: number;
  totalTax: number;
  totalSubtotal: number;
  currency: string;
  byCategory: CategorySummary[];
  byMonth: MonthlyExpenseSummary[];
}

export function detectCurrencySymbol(text: string): string {
  if (text.includes('₹') || /\bINR\b/i.test(text)) return 'INR';
  if (text.includes('€') || /\bEUR\b/i.test(text)) return 'EUR';
  if (text.includes('£') || /\bGBP\b/i.test(text)) return 'GBP';
  return 'USD';
}

export function parseCurrencyAmount(raw?: string | null): number {
  if (!raw) return 0;
  const cleaned = raw.replace(/[^0-9.-]/g, '');
  const val = Number.parseFloat(cleaned);
  return Number.isFinite(val) ? Math.round(val * 100) / 100 : 0;
}

export function categorizeExpense(merchant: string, fullText: string): ExpenseCategory {
  const hay = `${merchant} ${fullText}`.toLowerCase();
  if (/(coffee|cafe|espresso|roasters|restaurant|bistro|bakery|lunch|dinner|grill|pizza|starbucks|food)/.test(hay)) {
    return 'Meals & Dining';
  }
  if (/(airline|flight|uber|lyft|taxi|hotel|motel|parking|fuel|gas station|rail|transit|mileage)/.test(hay)) {
    return 'Travel & Transit';
  }
  if (/(cloud|saas|software|hosting|subscription|aws|google workspace|license|domain|ocr workers|vault storage)/.test(hay)) {
    return 'Office & Software';
  }
  if (/(architecture|consulting|legal|accounting|audit|retainer|calibration|studio|professional services|counsel)/.test(hay)) {
    return 'Professional Services';
  }
  if (/(paper|printer|toner|hardware|monitor|keyboard|office depot|staples|supplies|equipment)/.test(hay)) {
    return 'Supplies & Equipment';
  }
  if (/(electric|water|internet|broadband|mobile|telecom|wireless|utility)/.test(hay)) {
    return 'Utilities & Telecom';
  }
  return 'Other';
}

export function normalizeMonthKey(dateRaw: string, fallbackTimestamp: number): string {
  const isoMatch = dateRaw.match(/\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}`;
  }
  const parsed = Date.parse(dateRaw);
  const d = Number.isFinite(parsed) ? new Date(parsed) : new Date(fallbackTimestamp);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * Aggregates all active receipts and invoices into a tax-ready expense ledger.
 */
export function buildExpenseLedger(documents: DocumentRecord[]): ExpenseLedgerReport {
  const entries: ExpenseEntry[] = [];

  for (const doc of documents) {
    if (doc.trashed) continue;
    const combinedText = doc.pages.map((p) => p.ocrText).join('\n');
    const rec = doc.intelligence.receipt;
    const isFinancial =
      doc.docType === 'Receipt' ||
      doc.docType === 'Invoice' ||
      Boolean(rec?.total) ||
      doc.intelligence.entities.amounts.length > 0;

    if (!isFinancial) continue;

    let total = parseCurrencyAmount(rec?.total);
    let tax = parseCurrencyAmount(rec?.tax);
    let subtotal = parseCurrencyAmount(rec?.subtotal);

    if (total <= 0) {
      // Fallback: pick largest parsed currency amount from OCR text
      const amounts = doc.intelligence.entities.amounts.map((a) => parseCurrencyAmount(a)).filter((n) => n > 0);
      total = amounts.length > 0 ? Math.max(...amounts) : 0;
    }
    if (total <= 0) continue;

    if (subtotal <= 0 && tax > 0 && total > tax) {
      subtotal = Math.round((total - tax) * 100) / 100;
    } else if (subtotal <= 0) {
      subtotal = total;
    }

    const firstLine = combinedText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 2);
    const merchant = (rec?.merchant || firstLine || doc.title.replace(/\.pdf$/i, '')).slice(0, 64);
    const dateStr =
      rec?.date ||
      doc.intelligence.entities.dates[0] ||
      new Date(doc.createdAt).toISOString().slice(0, 10);
    const monthKey = normalizeMonthKey(dateStr, doc.createdAt);
    const currency = detectCurrencySymbol(combinedText);
    const category = categorizeExpense(merchant, combinedText);

    entries.push({
      documentId: doc.id,
      documentTitle: doc.title,
      merchant,
      date: dateStr,
      monthKey,
      category,
      currency,
      subtotal,
      tax,
      total,
      lineItemCount: rec?.lineItems?.length ?? 0,
    });
  }

  entries.sort((a, b) => b.monthKey.localeCompare(a.monthKey) || b.total - a.total);

  const totalSpend = Math.round(entries.reduce((s, e) => s + e.total, 0) * 100) / 100;
  const totalTax = Math.round(entries.reduce((s, e) => s + e.tax, 0) * 100) / 100;
  const totalSubtotal = Math.round(entries.reduce((s, e) => s + e.subtotal, 0) * 100) / 100;

  const catMap = new Map<ExpenseCategory, { total: number; tax: number; count: number }>();
  const monthMap = new Map<string, { total: number; tax: number; count: number }>();

  for (const e of entries) {
    const c = catMap.get(e.category) ?? { total: 0, tax: 0, count: 0 };
    c.total = Math.round((c.total + e.total) * 100) / 100;
    c.tax = Math.round((c.tax + e.tax) * 100) / 100;
    c.count += 1;
    catMap.set(e.category, c);

    const m = monthMap.get(e.monthKey) ?? { total: 0, tax: 0, count: 0 };
    m.total = Math.round((m.total + e.total) * 100) / 100;
    m.tax = Math.round((m.tax + e.tax) * 100) / 100;
    m.count += 1;
    monthMap.set(e.monthKey, m);
  }

  const byCategory: CategorySummary[] = Array.from(catMap.entries())
    .map(([category, v]) => ({
      category,
      total: v.total,
      tax: v.tax,
      count: v.count,
      sharePercent: totalSpend > 0 ? Math.round((v.total / totalSpend) * 100) : 0,
    }))
    .sort((a, b) => b.total - a.total);

  const byMonth: MonthlyExpenseSummary[] = Array.from(monthMap.entries())
    .map(([monthKey, v]) => ({ monthKey, ...v }))
    .sort((a, b) => b.monthKey.localeCompare(a.monthKey));

  return {
    entries,
    totalSpend,
    totalTax,
    totalSubtotal,
    currency: entries[0]?.currency || 'USD',
    byCategory,
    byMonth,
  };
}

function escapeCsvCell(value: string): string {
  // Neutralize Excel/Sheets formula injection on untrusted OCR merchant strings
  const neutralized = /^[=+\-@]/.test(value.trim()) ? `'${value}` : value;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

export function expenseLedgerToCsv(report: ExpenseLedgerReport): string {
  const header = ['Date', 'Month', 'Merchant', 'Category', 'Document', 'Currency', 'Subtotal', 'Tax', 'Total'];
  const rows = report.entries.map((e) => [
    e.date,
    e.monthKey,
    e.merchant,
    e.category,
    e.documentTitle,
    e.currency,
    e.subtotal.toFixed(2),
    e.tax.toFixed(2),
    e.total.toFixed(2),
  ]);
  rows.push([
    'TOTAL',
    '',
    `${report.entries.length} receipts/invoices`,
    '',
    '',
    report.currency,
    report.totalSubtotal.toFixed(2),
    report.totalTax.toFixed(2),
    report.totalSpend.toFixed(2),
  ]);
  return [header, ...rows].map((row) => row.map(escapeCsvCell).join(',')).join('\n');
}
