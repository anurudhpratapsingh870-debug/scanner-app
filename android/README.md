# NOVA SCAN — Native Android Studio Project

Production-grade native Android document scanner written in **Kotlin** and **Jetpack Compose (Material 3)** with a luminous Crimson-Ember & Obsidian visual architecture.

## Core Native Stack

- **UI**: Jetpack Compose Material 3 (`Theme.kt`, `MainActivity.kt`, floating frosted Obsidian dock, dark/light themes)
- **Camera**: CameraX `PreviewView` + `ImageAnalysis` (`DocumentAnalyzer`) + full-resolution `ImageCapture` (`CameraScanScreen.kt`)
- **Computer Vision**: OpenCV Android SDK (`OpenCvImageProcessor.kt`) — EXIF orientation normalization, Canny + convex 4-point contour detection, `warpPerspective`, morphological shadow removal, CLAHE, adaptive thresholding, unsharp masking, all 11 scan filters, manual adjustments, and Laplacian blur / glare / low-light checks
- **On-Device OCR**: Google ML Kit Text Recognition (`MlKitOcrEngine.kt`) preserving reading order & bounding boxes, plus offline entity extraction, classification, and smart filenames
- **PDF Engine**: Android `PdfDocument` + `PdfRenderer` (`NativePdfEngine.kt`) with searchable invisible OCR text layer, A4/A3/Letter/Legal/Auto sizing, compression presets, watermarks, headers/footers, page numbers, and atomic file writes
- **Persistence & Background Work**: Room (`NovaScanDatabase.kt`), DataStore (`SettingsDataStore.kt`), Hilt DI (`AppModule.kt`), and WorkManager (`BatchOcrWorker.kt`)
- **Security**: Hardware-backed `AndroidKeyStore` AES-256-GCM encryption + `BiometricPrompt` (`KeystoreVaultManager.kt`)
- **Monetization**: Google Play Billing 7 + central `BillingEntitlementManager` (`BillingEntitlementManager.kt`)
- **Optional Cloud AI Backend**: Retrofit + OkHttp + Kotlinx Serialization (`NovaScanApiService.kt`) connected to the Express backend (`/server.ts`)

## Opening & Running in Android Studio

1. Open the `/android` folder in **Android Studio Ladybug (2024.2+)** with **JDK 17** and **Android SDK 35**.
2. Start the NOVA SCAN Express backend on your host machine (`npm run dev` on port `3000`). Debug builds default `BuildConfig.API_BASE_URL` to `http://10.0.2.2:3000/` so the Android Emulator connects directly to your local backend.
3. Run unit tests:
   ```bash
   ./gradlew testDebugUnitTest
   ```
4. Build and install on a physical Android device or emulator:
   ```bash
   ./gradlew assembleDebug
   ```

## Privacy & Security Guarantee

- Core camera scanning, OpenCV enhancement, ML Kit OCR, Room storage, Keystore AES-256-GCM Vault, and PDF export run **100% locally on the device**.
- Cloud AI requests (`/api/ai/*`) are strictly **opt-in**, blocked when Offline-Only Mode is active, and require explicit user consent before transmitting text or images.
- Google Play Billing verification calls `POST /api/billing/verify` and requires `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` configured on your production backend — it never fakes subscription verification.
