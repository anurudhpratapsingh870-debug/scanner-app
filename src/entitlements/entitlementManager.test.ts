import test from 'node:test';
import assert from 'node:assert/strict';
import { checkEntitlement, getBatchPageLimit } from './entitlementManager';

test('Free growth tier unlocks all core & advanced scanner tools while tracking Cloud AI quota', () => {
  const baseUsage = {
    cloudOcrCallsThisMonth: 0,
    aiAssistantQueriesThisMonth: 0,
    pdfsExportedThisMonth: 0,
  };

  assert.equal(checkEntitlement('free', 'standard_scan', baseUsage).allowed, true);
  assert.equal(checkEntitlement('free', 'secure_vault', baseUsage).allowed, true);
  assert.equal(checkEntitlement('free', 'searchable_pdf', baseUsage).allowed, true);
  assert.equal(checkEntitlement('free', 'pdf_merge_split', baseUsage).allowed, true);
  assert.equal(checkEntitlement('free', 'docx_xlsx_export', baseUsage).allowed, true);
  assert.equal(checkEntitlement('free', 'id_book_mode', baseUsage).allowed, true);
  assert.equal(checkEntitlement('free', 'pii_redaction', baseUsage).allowed, true);
  assert.equal(checkEntitlement('free', 'expense_tracker', baseUsage).allowed, true);
  assert.equal(getBatchPageLimit('free'), 100);

  const exhaustedUsage = { ...baseUsage, cloudOcrCallsThisMonth: 50 };
  const ocrDecision = checkEntitlement('free', 'cloud_ocr', exhaustedUsage);
  assert.equal(ocrDecision.allowed, false);
  assert.equal(ocrDecision.remainingQuota, 0);
});

test('Premium tier provides expanded Cloud AI quotas and 200-page batches', () => {
  const usage = {
    cloudOcrCallsThisMonth: 75,
    aiAssistantQueriesThisMonth: 60,
    pdfsExportedThisMonth: 14,
  };
  assert.equal(checkEntitlement('premium', 'secure_vault', usage).allowed, true);
  assert.equal(checkEntitlement('premium', 'docx_xlsx_export', usage).allowed, true);
  assert.equal(checkEntitlement('premium', 'cloud_ocr', usage).allowed, true);
  assert.equal(getBatchPageLimit('premium'), 200);
});
