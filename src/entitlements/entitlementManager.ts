import type { SubscriptionTier, UsageMetrics } from '../types/document';

export type EntitlementFeature =
  | 'standard_scan'
  | 'batch_scan_unlimited'
  | 'high_quality_pdf'
  | 'searchable_pdf'
  | 'pdf_merge_split'
  | 'custom_watermark'
  | 'digital_signature'
  | 'secure_vault'
  | 'cloud_ocr'
  | 'ai_assistant'
  | 'table_extraction'
  | 'document_comparison'
  | 'docx_xlsx_export'
  | 'id_book_mode'
  | 'pii_redaction'
  | 'expense_tracker';

export interface TierLimits {
  tier: SubscriptionTier;
  label: string;
  priceMonthly: string;
  priceAnnual: string;
  maxBatchPages: number;
  monthlyCloudOcrLimit: number;
  monthlyAiQueriesLimit: number;
  allowedFeatures: Record<EntitlementFeature, boolean>;
}

const ALL_UNLOCKED: Record<EntitlementFeature, boolean> = {
  standard_scan: true,
  batch_scan_unlimited: true,
  high_quality_pdf: true,
  searchable_pdf: true,
  pdf_merge_split: true,
  custom_watermark: true,
  digital_signature: true,
  secure_vault: true,
  cloud_ocr: true,
  ai_assistant: true,
  table_extraction: true,
  document_comparison: true,
  docx_xlsx_export: true,
  id_book_mode: true,
  pii_redaction: true,
  expense_tracker: true,
};

/**
 * Growth-first packaging: every scanning, PDF, Word/Excel export, ID/Book,
 * PII redaction, Form Fill, Expense Tracker, and Vault feature is unlocked in Free.
 * Pro provides expanded monthly Cloud AI & OCR allowances for heavy teams.
 */
export const TIER_CONFIGS: Record<SubscriptionTier, TierLimits> = {
  free: {
    tier: 'free',
    label: 'Free (All Tools Unlocked)',
    priceMonthly: '$0',
    priceAnnual: '$0',
    maxBatchPages: 100,
    monthlyCloudOcrLimit: 50,
    monthlyAiQueriesLimit: 50,
    allowedFeatures: { ...ALL_UNLOCKED },
  },
  premium: {
    tier: 'premium',
    label: 'Nova Scan Pro',
    priceMonthly: '$6.99 / mo',
    priceAnnual: '$49.99 / yr',
    maxBatchPages: 200,
    monthlyCloudOcrLimit: 1000,
    monthlyAiQueriesLimit: 1000,
    allowedFeatures: { ...ALL_UNLOCKED },
  },
};

export interface EntitlementDecision {
  allowed: boolean;
  reason?: string;
  remainingQuota?: number;
  requiresUpgrade: boolean;
}

/**
 * Central Entitlement Manager that verifies subscription permissions and quotas
 * independently of UI components.
 */
export function checkEntitlement(
  tier: SubscriptionTier,
  feature: EntitlementFeature,
  usage: UsageMetrics,
  context?: { batchPageCount?: number }
): EntitlementDecision {
  const config = TIER_CONFIGS[tier];

  if (!config.allowedFeatures[feature]) {
    return {
      allowed: false,
      reason: `This capability requires Nova Scan Pro (${feature.replace(/_/g, ' ')}).`,
      requiresUpgrade: true,
    };
  }

  if (feature === 'cloud_ocr') {
    const remaining = Math.max(0, config.monthlyCloudOcrLimit - usage.cloudOcrCallsThisMonth);
    if (remaining <= 0) {
      return {
        allowed: false,
        reason: `Monthly Cloud OCR allowance (${config.monthlyCloudOcrLimit}) reached.`,
        remainingQuota: 0,
        requiresUpgrade: tier === 'free',
      };
    }
    return { allowed: true, remainingQuota: remaining, requiresUpgrade: false };
  }

  if (feature === 'ai_assistant') {
    const remaining = Math.max(0, config.monthlyAiQueriesLimit - usage.aiAssistantQueriesThisMonth);
    if (remaining <= 0) {
      return {
        allowed: false,
        reason: `Monthly AI Assistant allowance (${config.monthlyAiQueriesLimit}) reached.`,
        remainingQuota: 0,
        requiresUpgrade: tier === 'free',
      };
    }
    return { allowed: true, remainingQuota: remaining, requiresUpgrade: false };
  }

  if (context?.batchPageCount !== undefined && context.batchPageCount > config.maxBatchPages) {
    return {
      allowed: false,
      reason: `${config.label} supports up to ${config.maxBatchPages} pages per batch scan.`,
      requiresUpgrade: tier === 'free',
    };
  }

  return { allowed: true, requiresUpgrade: false };
}

export function getBatchPageLimit(tier: SubscriptionTier): number {
  return TIER_CONFIGS[tier].maxBatchPages;
}
