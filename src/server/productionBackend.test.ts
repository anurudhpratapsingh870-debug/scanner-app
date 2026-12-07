import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SlidingWindowRateLimiter } from './rateLimiter';
import {
  createServiceAccountJwt,
  mapPlaySubscriptionResponse,
  parseServiceAccountJson,
  verifyGooglePlaySubscription,
} from './playBillingVerifier';

const ROOT = path.resolve(process.cwd());
const BASE_URL = 'http://localhost:3000';

test('SlidingWindowRateLimiter enforces limits and resets after window expires', () => {
  const limiter = new SlidingWindowRateLimiter(3, 10_000);
  const t0 = 1_000_000;

  assert.equal(limiter.check('ip:1', t0).allowed, true);
  assert.equal(limiter.check('ip:1', t0 + 100).allowed, true);
  assert.equal(limiter.check('ip:1', t0 + 200).remaining, 0);

  const blocked = limiter.check('ip:1', t0 + 300);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds >= 9);

  // Separate client IP is unaffected
  assert.equal(limiter.check('ip:2', t0 + 300).allowed, true);

  // After window slides past t0, original IP is allowed again
  assert.equal(limiter.check('ip:1', t0 + 10_050).allowed, true);
});

test('Play Billing verifier generates valid RS256 OAuth2 JWT and maps active/expired subscriptions', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  const rawB64 = Buffer.from(
    JSON.stringify({
      client_email: 'play-verify@novascan.iam.gserviceaccount.com',
      private_key: privateKey,
    })
  ).toString('base64');

  const parsed = parseServiceAccountJson(rawB64);
  assert.equal(parsed.client_email, 'play-verify@novascan.iam.gserviceaccount.com');

  const jwt = createServiceAccountJwt(parsed, 1_700_000_000);
  const [headerB64, payloadB64, sigB64] = jwt.split('.');
  assert.ok(headerB64 && payloadB64 && sigB64);

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  const sigBuf = Buffer.from(sigB64.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  assert.equal(verifier.verify(publicKey, sigBuf), true);

  const active = mapPlaySubscriptionResponse('novascan_pro_annual', {
    subscriptionState: 'SUBSCRIPTION_STATE_ACTIVE',
    latestOrderId: 'GPA.1234-5678',
    lineItems: [
      {
        productId: 'novascan_pro_annual',
        expiryTime: '2027-12-06T00:00:00Z',
        autoRenewingPlan: { autoRenewEnabled: true },
      },
    ],
  });
  assert.equal(active.verified, true);
  assert.equal(active.tier, 'PRO_ANNUAL');
  assert.equal(active.autoRenewing, true);

  const expired = mapPlaySubscriptionResponse('novascan_pro_monthly', {
    subscriptionState: 'SUBSCRIPTION_STATE_EXPIRED',
  });
  assert.equal(expired.verified, false);
  assert.equal(expired.tier, 'FREE');
});

test('Play Billing verifier enforces packageName allowlist and SKU allowlist', async () => {
  const badPkg = await verifyGooglePlaySubscription(
    {
      packageName: 'com.evil.clone',
      productId: 'novascan_pro_annual',
      purchaseToken: 'tok_123',
    },
    { ANDROID_PACKAGE_NAME: 'com.novascan.app' }
  );
  assert.equal(badPkg.httpStatus, 403);
  assert.equal(badPkg.verified, false);

  const badSku = await verifyGooglePlaySubscription(
    {
      packageName: 'com.novascan.app',
      productId: 'unknown_sku',
      purchaseToken: 'tok_123',
    },
    { ANDROID_PACKAGE_NAME: 'com.novascan.app' }
  );
  assert.equal(badSku.httpStatus, 400);
  assert.equal(badSku.verified, false);
});

test('Android Play Store production release artifacts and security rules are complete', () => {
  const manifest = fs.readFileSync(path.join(ROOT, 'android/app/src/main/AndroidManifest.xml'), 'utf8');
  assert.ok(manifest.includes('android:usesCleartextTraffic="false"'), 'Release manifest must disable cleartext traffic');
  assert.ok(manifest.includes('android:networkSecurityConfig="@xml/network_security_config"'));
  assert.ok(manifest.includes('android:dataExtractionRules="@xml/data_extraction_rules"'));
  assert.ok(manifest.includes('android:icon="@mipmap/ic_launcher"'));

  const gradle = fs.readFileSync(path.join(ROOT, 'android/app/build.gradle.kts'), 'utf8');
  assert.ok(gradle.includes('signingConfigs'), 'Release signingConfigs must be configured');
  assert.ok(gradle.includes('isMinifyEnabled = true'));
  assert.ok(gradle.includes('isShrinkResources = true'));
  assert.ok(!gradle.includes('api.novascan.example'), 'No placeholder domain in release build.gradle.kts');

  const secondary = fs.readFileSync(
    path.join(ROOT, 'android/app/src/main/java/com/novascan/app/ui/screens/SecondaryScreens.kt'),
    'utf8'
  );
  assert.ok(secondary.includes('if (BuildConfig.DEBUG'), 'Debug tier toggle must be gated by BuildConfig.DEBUG');
  assert.ok(secondary.includes('Privacy Policy'));
  assert.ok(secondary.includes('Manage in Play'));

  const requiredFiles = [
    'android/keystore.properties.example',
    'android/PLAY_STORE_RELEASE.md',
    'android/app/src/main/res/xml/network_security_config.xml',
    'android/app/src/main/res/xml/backup_rules.xml',
    'android/app/src/main/res/xml/data_extraction_rules.xml',
    'android/app/src/main/res/drawable/ic_launcher_background.xml',
    'android/app/src/main/res/drawable/ic_launcher_foreground.xml',
    'android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml',
    'android/app/src/main/res/mipmap-anydpi-v26/ic_launcher_round.xml',
  ];
  for (const rel of requiredFiles) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `Missing production file: ${rel}`);
  }
});

test('Live production backend serves legal pages, security headers, rate-limit headers, and strict validation', async () => {
  const privacyRes = await fetch(`${BASE_URL}/privacy`);
  assert.equal(privacyRes.status, 200);
  assert.equal(privacyRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(privacyRes.headers.get('x-powered-by'), null);
  const privacyHtml = await privacyRes.text();
  assert.ok(privacyHtml.includes('NOVA SCAN') && privacyHtml.includes('Privacy Policy'));

  const termsRes = await fetch(`${BASE_URL}/terms`);
  assert.equal(termsRes.status, 200);
  const termsHtml = await termsRes.text();
  assert.ok(termsHtml.includes('Terms of Service') && termsHtml.includes('Google Play'));

  // Reject unsupported image MIME (SVG) on OCR endpoint
  const badMimeRes = await fetch(`${BASE_URL}/api/ai/ocr`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ imageDataUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' }),
  });
  assert.equal(badMimeRes.status, 400);
  assert.ok(badMimeRes.headers.get('x-ratelimit-limit'), 'Rate limit header must be present');

  // Reject unauthorized packageName on billing verify
  const badPkgRes = await fetch(`${BASE_URL}/api/billing/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      packageName: 'com.unauthorized.app',
      productId: 'novascan_pro_annual',
      purchaseToken: 'fake_token',
    }),
  });
  assert.equal(badPkgRes.status, 403);
});
