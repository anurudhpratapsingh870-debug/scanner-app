function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderLegalShell(title: string, bodyHtml: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} — NOVA SCAN</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #F4F4F6; color: #111114; line-height: 1.65; }
    header { background: linear-gradient(135deg, #3D0404, #861108 45%, #D4471A 82%, #F2913D); color: #fff; padding: 36px 20px; }
    header .inner, main { max-width: 780px; margin: 0 auto; }
    header h1 { margin: 0; font-size: 28px; letter-spacing: -0.02em; color: #fff; }
    header p { margin: 8px 0 0; color: rgba(255, 255, 255, 0.9); font-size: 14px; }
    main { background: #fff; margin: 24px auto 48px; padding: 28px 24px; border-radius: 20px; box-shadow: 0 2px 16px rgba(17,17,20,0.06); }
    h2 { margin-top: 24px; font-size: 18px; color: #111114; }
    main p, main li { font-size: 14px; color: #3F3F46; }
    ul { padding-left: 20px; }
    a { color: #C83E14; }
  </style>
</head>
<body>
  <header>
    <div class="inner">
      <h1>NOVA SCAN — ${escapeHtml(title)}</h1>
      <p>Effective Date: December 2026 · Offline-First Android Document Scanner &amp; PDF Studio</p>
    </div>
  </header>
  <main>${bodyHtml}</main>
</body>
</html>`;
}

export function renderPrivacyPolicyHtml(supportEmail: string): string {
  const email = escapeHtml(supportEmail);
  return renderLegalShell(
    'Privacy Policy',
    `
    <h2>1. Offline-First Architecture</h2>
    <p>NOVA SCAN processes camera capture, edge detection, perspective correction, image filters, on-device OCR (Google ML Kit), PDF creation, merge/split, digital signatures, and AES-256-GCM Secure Vault encryption locally on your Android device.</p>

    <h2>2. Data We Collect and Why</h2>
    <ul>
      <li><strong>Camera &amp; Photos:</strong> Used solely to capture or import documents you select. Images remain stored privately inside app-local storage on your device.</li>
      <li><strong>Biometric Authentication:</strong> Used via Android BiometricPrompt and Android Keystore to unlock your encrypted Secure Vault. Biometric data never leaves Android hardware security modules.</li>
      <li><strong>Optional Cloud AI Processing:</strong> Only if you explicitly enable Cloud AI consent and tap a Cloud AI action (Cloud OCR, Summarize, Translate, Table Extraction, or Q&amp;A) is the selected document text or page image transmitted over HTTPS to our backend to generate your requested output. We do not retain or train models on your uploaded documents.</li>
      <li><strong>Google Play Billing:</strong> Subscription purchase tokens are verified with Google Play Developer API solely to confirm active NOVA SCAN Pro entitlement.</li>
    </ul>

    <h2>3. Offline-Only Mode &amp; Data Deletion</h2>
    <p>You can enable <strong>Offline-Only Privacy Mode</strong> at any time in Profile &amp; Settings to disable all network requests. You may permanently delete individual scans, empty Trash, or delete all local app data from Settings or by uninstalling the app.</p>

    <h2>4. Security</h2>
    <p>All network communication uses HTTPS/TLS. Encrypted Secure Vault records are protected using hardware-backed Android Keystore AES-256-GCM keys and excluded from Android cloud backups.</p>

    <h2>5. Contact &amp; Data Requests</h2>
    <p>For privacy inquiries or data deletion questions, contact <a href="mailto:${email}">${email}</a>.</p>
    `
  );
}

export function renderTermsOfServiceHtml(supportEmail: string): string {
  const email = escapeHtml(supportEmail);
  return renderLegalShell(
    'Terms of Service',
    `
    <h2>1. Acceptance of Terms</h2>
    <p>By downloading or using NOVA SCAN, you agree to these Terms of Service and our <a href="/privacy">Privacy Policy</a>.</p>

    <h2>2. License &amp; Permitted Use</h2>
    <p>NOVA SCAN grants you a personal, non-exclusive, revocable license to scan, process, organize, and export documents you own or are authorized to handle. You are responsible for ensuring compliance with applicable copyright, privacy, and document-retention laws.</p>

    <h2>3. Subscriptions &amp; Google Play Billing</h2>
    <ul>
      <li>NOVA SCAN offers a Free tier and optional auto-renewing NOVA SCAN Pro subscriptions (Monthly or Annual) billed through your Google Play account.</li>
      <li>Subscriptions renew automatically unless canceled at least 24 hours before the end of the current billing period in <strong>Google Play &gt; Payments &amp; subscriptions</strong>.</li>
      <li>Refunds and billing disputes are handled directly under Google Play&rsquo;s refund policy.</li>
    </ul>

    <h2>4. Optional Cloud AI Features</h2>
    <p>Cloud AI OCR, summarization, translation, and Q&amp;A are optional productivity aids. Always review critical legal, medical, or financial figures against original scanned pages before relying on automated outputs.</p>

    <h2>5. Contact</h2>
    <p>Questions or support requests: <a href="mailto:${email}">${email}</a>.</p>
    `
  );
}
