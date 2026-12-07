# NOVA SCAN — Google Play Store Production Release Checklist

This guide covers building, signing, and uploading **NOVA SCAN** (`com.novascan.app`) to Google Play Console for public customer release.

---

## 1. Deploy Your Production Backend (Cloud Run / HTTPS)

Your NOVA SCAN backend (`server.ts`) serves optional Cloud AI features, Google Play subscription verification, and public legal pages:
- **Health check**: `GET https://<your-backend>/api/health`
- **Privacy Policy URL** (for Play Console): `https://<your-backend>/privacy`
- **Terms of Service URL** (for Play Console): `https://<your-backend>/terms`

Set these environment variables on your production server (see `/.env.example`):
- `NODE_ENV=production`
- `GEMINI_API_KEY=<your-gemini-key>`
- `ANDROID_PACKAGE_NAME=com.novascan.app`
- `ALLOWED_PLAY_SKUS=novascan_pro_monthly,novascan_pro_annual`
- `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON=<service-account-json-or-base64>`
- `SUPPORT_EMAIL=<your-support-email>`
- `AI_RATE_LIMIT_PER_MIN=30`

---

## 2. Generate Your Play Store Upload Keystore

Run once locally (keep the `.jks` file and passwords safely backed up—never commit them to git):

```bash
keytool -genkey -v \
  -keystore nova-scan-upload.jks \
  -keyalg RSA -keysize 2048 -validity 10000 \
  -alias nova_upload
```

Copy `android/keystore.properties.example` to `android/keystore.properties` and fill in your keystore path, alias, and passwords.

---

## 3. Build the Signed Android App Bundle (`.aab`)

Open `/android` in Android Studio (JDK 17 / Android SDK 35) or run from the `android/` folder:

```bash
./gradlew bundleRelease -PNOVA_SCAN_API_URL=https://<your-production-backend>/
```

Signed bundle output:
`android/app/build/outputs/bundle/release/app-release.aab`

Upload `app-release.aab` to **Google Play Console → Testing → Internal testing** first, then promote to **Production**.

---

## 4. Configure Google Play Console Subscriptions & Verification

1. In **Google Play Console → Monetize → Products → Subscriptions**, create two subscription products matching `BillingEntitlementManager.kt`:
   - `novascan_pro_monthly`
   - `novascan_pro_annual`
2. In **Google Cloud Console → IAM → Service Accounts**, create a service account, download its JSON key, and grant it **View financial data** + **Manage orders and subscriptions** access under **Play Console → Users and permissions**.
3. Store that JSON key in your backend's `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` secret so `POST /api/billing/verify` cryptographically validates customer purchases via `androidpublisher v3`.

---

## 5. Google Play Console Data Safety Form Reference

- **Offline-first local storage**: Scans, filters, OCR (ML Kit), PDFs, and AES-256-GCM Secure Vault data stay on-device and are excluded from Android cloud backup (`backup_rules.xml` / `data_extraction_rules.xml`).
- **Optional Cloud AI**: Only transmitted over HTTPS (`usesCleartextTraffic="false"`) after explicit user opt-in consent; ephemeral processing, not used for advertising.
- **Data Deletion**: Users can delete individual documents, empty Trash, or tap **Delete All Local Scans** in Profile & Settings.
- **Privacy Policy URL**: `https://<your-backend>/privacy`
