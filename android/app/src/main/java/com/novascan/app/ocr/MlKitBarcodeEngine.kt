package com.novascan.app.ocr

import android.graphics.Bitmap
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.common.InputImage
import kotlinx.coroutines.tasks.await
import java.net.URI
import javax.inject.Inject
import javax.inject.Singleton

data class ParsedBarcodeResult(
    val raw: String,
    val type: String,
    val title: String,
    val details: String,
    val safeUrl: String? = null
)

/**
 * On-device Google ML Kit QR & Barcode Scanner with strict URI scheme safety checks.
 */
@Singleton
class MlKitBarcodeEngine @Inject constructor() {

    private val scanner = BarcodeScanning.getClient()

    suspend fun scanBitmap(bitmap: Bitmap): List<ParsedBarcodeResult> {
        val image = InputImage.fromBitmap(bitmap, 0)
        val barcodes = scanner.process(image).await()
        return barcodes.mapNotNull { it.rawValue }.map { parsePayload(it) }
    }

    companion object {
        fun parsePayload(rawInput: String): ParsedBarcodeResult {
            val raw = rawInput.trim()
            if (raw.startsWith("WIFI:", ignoreCase = true)) {
                val ssid = Regex("S:([^;]+)").find(raw)?.groupValues?.getOrNull(1) ?: "Wi-Fi"
                val sec = Regex("T:([^;]+)").find(raw)?.groupValues?.getOrNull(1) ?: "Open"
                return ParsedBarcodeResult(raw, "wifi", "Wi-Fi: $ssid", "Security: $sec")
            }
            if (raw.startsWith("upi://pay?", ignoreCase = true)) {
                val pa = Regex("pa=([^&]+)").find(raw)?.groupValues?.getOrNull(1) ?: "Merchant"
                val am = Regex("am=([^&]+)").find(raw)?.groupValues?.getOrNull(1)
                return ParsedBarcodeResult(
                    raw,
                    "upi",
                    "UPI Payment",
                    if (am != null) "VPA: $pa · Amount: $am" else "VPA: $pa"
                )
            }
            if (raw.startsWith("BEGIN:VCARD", ignoreCase = true)) {
                val fn = Regex("FN:([^\\r\\n]+)", RegexOption.IGNORE_CASE).find(raw)?.groupValues?.getOrNull(1)
                    ?: "Contact"
                return ParsedBarcodeResult(raw, "vcard", "Contact: $fn", "vCard detected")
            }
            val uri = runCatching { URI(raw) }.getOrNull()
            val scheme = uri?.scheme?.lowercase()
            if (scheme == "https" || scheme == "http") {
                return ParsedBarcodeResult(
                    raw = raw,
                    type = "url",
                    title = uri.host ?: "Web Link",
                    details = raw,
                    safeUrl = raw
                )
            }
            if (scheme != null && (scheme == "javascript" || scheme == "data" || scheme == "file")) {
                return ParsedBarcodeResult(
                    raw = raw,
                    type = "text",
                    title = "Blocked Unsafe URI Scheme",
                    details = "Displayed as plain text for safety.",
                    safeUrl = null
                )
            }
            return ParsedBarcodeResult(raw, "text", "Barcode / Text", raw)
        }
    }
}
