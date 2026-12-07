import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const ANDROID_ROOT = path.join(ROOT, 'android');
const BASE_URL = 'http://localhost:3000';

// Minimal valid 1x1 white PNG for multimodal /api/ai/ocr contract check
const TINY_WHITE_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function collectKotlinFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectKotlinFiles(full));
    else if (entry.name.endsWith('.kt')) out.push(full);
  }
  return out;
}

test('Android project structure & zero TODO/FIXME placeholders across all Kotlin files', () => {
  const required = [
    'settings.gradle.kts',
    'build.gradle.kts',
    'gradle.properties',
    'app/build.gradle.kts',
    'app/proguard-rules.pro',
    'app/src/main/AndroidManifest.xml',
    'app/src/main/res/xml/file_paths.xml',
    'README.md',
  ];
  for (const rel of required) {
    assert.ok(fs.existsSync(path.join(ANDROID_ROOT, rel)), `Missing required Android file: ${rel}`);
  }

  const ktFiles = collectKotlinFiles(ANDROID_ROOT);
  assert.ok(ktFiles.length >= 18, `Expected at least 18 Kotlin files, found ${ktFiles.length}`);

  for (const file of ktFiles) {
    const content = fs.readFileSync(file, 'utf8');
    assert.match(content, /^package com\.novascan\.app/m, `Invalid package header in ${file}`);
    assert.doesNotMatch(content, /\b(TODO|FIXME|NotImplementedError)\b/, `Found stub/TODO in ${file}`);
  }
});

test('Android OpenCV engine implements all 11 Adobe Scan / CamScanner filter presets and EXIF + perspective warp', () => {
  const processor = fs.readFileSync(
    path.join(ANDROID_ROOT, 'app/src/main/java/com/novascan/app/vision/OpenCvImageProcessor.kt'),
    'utf8'
  );
  const presets = [
    'ORIGINAL',
    'AUTO_ENHANCE',
    'DOCUMENT',
    'BLACK_AND_WHITE',
    'GRAYSCALE',
    'COLOR',
    'MAGIC_COLOR',
    'PHOTO',
    'HIGH_CONTRAST',
    'NATURAL',
    'CLEAN_BACKGROUND',
  ];
  for (const preset of presets) {
    assert.ok(
      processor.includes(`FilterPreset.${preset}`),
      `OpenCvImageProcessor missing branch for FilterPreset.${preset}`
    );
  }
  assert.ok(processor.includes('getPerspectiveTransform') && processor.includes('warpPerspective'));
  assert.ok(processor.includes('ExifInterface'));
  assert.ok(processor.includes('assessCaptureQuality'));
});

test('Android CameraX, Editor, PDF Engine, Keystore Vault, and Play Billing meet Adobe Scan benchmarks', () => {
  const camera = fs.readFileSync(
    path.join(ANDROID_ROOT, 'app/src/main/java/com/novascan/app/ui/screens/CameraScanScreen.kt'),
    'utf8'
  );
  for (const token of ['PreviewView', 'ImageAnalysis', 'ImageCapture', 'FocusMeteringAction', 'setExposureCompensationIndex', 'enableTorch', 'setZoomRatio']) {
    assert.ok(camera.includes(token), `CameraScanScreen missing ${token}`);
  }

  const editor = fs.readFileSync(
    path.join(ANDROID_ROOT, 'app/src/main/java/com/novascan/app/ui/screens/DocumentEditorScreen.kt'),
    'utf8'
  );
  for (const token of ['EditorToolMode.CROP', 'EditorToolMode.CLEANUP', 'applyQuadCrop', 'saveCleanedPage']) {
    assert.ok(editor.includes(token), `DocumentEditorScreen missing ${token}`);
  }

  const pdf = fs.readFileSync(
    path.join(ANDROID_ROOT, 'app/src/main/java/com/novascan/app/pdf/NativePdfEngine.kt'),
    'utf8'
  );
  for (const token of ['PdfDocument', 'PdfRenderer', 'mergeDocumentsToPdf', 'splitPdfByRanges', 'exportDocumentPagesToImages', 'renameTo']) {
    assert.ok(pdf.includes(token), `NativePdfEngine missing ${token}`);
  }

  const vault = fs.readFileSync(
    path.join(ANDROID_ROOT, 'app/src/main/java/com/novascan/app/security/KeystoreVaultManager.kt'),
    'utf8'
  );
  for (const token of ['AndroidKeyStore', 'AES/GCM/NoPadding', 'BiometricPrompt', 'setKeySize(256)']) {
    assert.ok(vault.includes(token), `KeystoreVaultManager missing ${token}`);
  }
});

test('Android native upgrade engines (Word/Excel, ID/Book, Redaction/Form, Expense Tracker, ML Kit QR) & Free Growth Tier are wired', () => {
  const upgradeFiles = [
    'app/src/main/java/com/novascan/app/export/NativeOfficeExporter.kt',
    'app/src/main/java/com/novascan/app/vision/IdAndBookLayoutEngine.kt',
    'app/src/main/java/com/novascan/app/vision/RedactionAndFormEngine.kt',
    'app/src/main/java/com/novascan/app/finance/ExpenseTrackerEngine.kt',
    'app/src/main/java/com/novascan/app/ocr/MlKitBarcodeEngine.kt',
  ];
  for (const rel of upgradeFiles) {
    assert.ok(fs.existsSync(path.join(ANDROID_ROOT, rel)), `Missing native upgrade engine: ${rel}`);
  }

  const gradle = fs.readFileSync(path.join(ANDROID_ROOT, 'app/build.gradle.kts'), 'utf8');
  assert.ok(gradle.includes('com.google.mlkit:barcode-scanning:17.3.0'), 'Missing ML Kit barcode-scanning dependency');

  const billing = fs.readFileSync(
    path.join(ANDROID_ROOT, 'app/src/main/java/com/novascan/app/billing/BillingEntitlementManager.kt'),
    'utf8'
  );
  assert.ok(billing.includes('FREE_CLOUD_OCR_LIMIT = 50'), 'Free Growth Tier should allow 50 Cloud OCR calls/mo');
  assert.ok(billing.includes('FeatureKey.SECURE_VAULT'), 'BillingEntitlementManager missing SECURE_VAULT');

  const vm = fs.readFileSync(
    path.join(ANDROID_ROOT, 'app/src/main/java/com/novascan/app/ui/NovaScanViewModel.kt'),
    'utf8'
  );
  for (const token of [
    'exportAndShareDocx',
    'exportAndShareXlsx',
    'exportExpenseReportCsv',
    'exportExpenseReportXlsx',
    'burnRedactionsAndSave',
    'composeIdSheetAndSave',
    'splitBookAndSave',
    'scanQrFromBitmap',
  ]) {
    assert.ok(vm.includes(token), `NovaScanViewModel missing ${token}`);
  }
});

test('1:1 Android Retrofit API contract matches Express server.ts routes', () => {
  const retrofitSrc = fs.readFileSync(
    path.join(ANDROID_ROOT, 'app/src/main/java/com/novascan/app/data/remote/NovaScanApiService.kt'),
    'utf8'
  );
  const serverSrc = fs.readFileSync(path.join(ROOT, 'server.ts'), 'utf8');

  const routeRegex = /@(?:GET|POST)\("([^"]+)"\)/g;
  const routes: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = routeRegex.exec(retrofitSrc)) !== null) {
    routes.push('/' + match[1].replace(/^\/+/, ''));
  }

  assert.ok(routes.length >= 7, `Expected >=7 Retrofit endpoints, found ${routes.length}`);
  for (const route of routes) {
    assert.ok(serverSrc.includes(`'${route}'`), `Backend server.ts missing Retrofit route ${route}`);
  }
});

test('Live Express backend E2E: health, CORS, Android source explorer security, and Play Billing verification', async () => {
  const healthRes = await fetch(`${BASE_URL}/api/health`);
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.headers.get('access-control-allow-origin'), '*');
  const health = (await healthRes.json()) as { ok: boolean; aiConfigured: boolean; androidProjectFiles: number };
  assert.equal(health.ok, true);
  assert.ok(health.androidProjectFiles >= 25);

  const listRes = await fetch(`${BASE_URL}/api/android/files`);
  assert.equal(listRes.status, 200);
  const listJson = (await listRes.json()) as { count: number };
  assert.ok(listJson.count >= 25);

  const traversalRes = await fetch(`${BASE_URL}/api/android/file?path=../package.json`);
  assert.equal(traversalRes.status, 400);

  const billingMissing = await fetch(`${BASE_URL}/api/billing/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ packageName: 'com.novascan.app' }),
  });
  assert.equal(billingMissing.status, 400);

  const billingUnconfigured = await fetch(`${BASE_URL}/api/billing/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      packageName: 'com.novascan.app',
      productId: 'novascan_pro_annual',
      purchaseToken: 'test-token-123',
    }),
  });
  assert.equal(billingUnconfigured.status, 501);
  const billJson = (await billingUnconfigured.json()) as { verified: boolean };
  assert.equal(billJson.verified, false);
});

test('Live Express backend E2E: all 5 Gemini AI endpoints (summarize, translate, extract-table, qa, ocr)', async () => {
  const sampleText = [
    'ACME CLOUD SERVICES INC.',
    'Invoice #INV-2026-089 | Date: 2026-03-14 | Due: 2026-04-15',
    'Item | Qty | Rate | Amount',
    'Dedicated OCR Workers | 2 | $500.00 | $1,000.00',
    'Encrypted Vault Storage | 1 | $450.00 | $450.00',
    'Total Amount Due: $1,450.00',
  ].join('\n');

  async function postWithRetry(endpoint: string, payload: unknown): Promise<Response> {
    let res = await fetch(`${BASE_URL}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.status >= 500) {
      await new Promise((r) => setTimeout(r, 800));
      res = await fetch(`${BASE_URL}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
    }
    return res;
  }

  const sumRes = await postWithRetry('/api/ai/summarize', { title: 'Invoice_2026_089.pdf', text: sampleText });
  const transRes = await postWithRetry('/api/ai/translate', {
    text: 'Total Amount Due: $1,450.00. Due April 15, 2026.',
    targetLanguage: 'Spanish',
  });
  const tblRes = await postWithRetry('/api/ai/extract-table', { text: sampleText });
  const qaRes = await postWithRetry('/api/ai/qa', {
    documentTitle: 'Invoice_2026_089.pdf',
    documentText: sampleText,
    question: 'What is the total amount due?',
  });
  const ocrRes = await postWithRetry('/api/ai/ocr', { imageDataUrl: TINY_WHITE_PNG_DATA_URL });

  assert.equal(sumRes.status, 200);
  const sumJson = (await sumRes.json()) as { summary: string; keyPoints: string[] };
  assert.ok(sumJson.summary.length > 10);

  assert.equal(transRes.status, 200);
  const transJson = (await transRes.json()) as { translatedText: string };
  assert.ok(transJson.translatedText.length > 5);

  assert.equal(tblRes.status, 200);
  const tblJson = (await tblRes.json()) as { tables: Array<{ headers: string[]; rows: string[][] }> };
  assert.ok(Array.isArray(tblJson.tables) && tblJson.tables.length >= 1);

  assert.equal(qaRes.status, 200);
  const qaJson = (await qaRes.json()) as { answer: string };
  assert.ok(qaJson.answer.includes('1,450'));

  assert.equal(ocrRes.status, 200);
  const ocrJson = (await ocrRes.json()) as { docType: string };
  assert.ok(typeof ocrJson.docType === 'string');
});
