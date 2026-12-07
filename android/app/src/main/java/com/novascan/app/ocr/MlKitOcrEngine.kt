package com.novascan.app.ocr

import android.graphics.Bitmap
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import com.novascan.app.domain.DocumentType
import kotlinx.coroutines.tasks.await
import kotlinx.serialization.Serializable
import javax.inject.Inject
import javax.inject.Singleton

@Serializable
data class OcrBlockBox(
    val text: String,
    val leftNorm: Float,
    val topNorm: Float,
    val rightNorm: Float,
    val bottomNorm: Float
)

data class ExtractedEntities(
    val emails: List<String>,
    val phones: List<String>,
    val dates: List<String>,
    val amounts: List<String>
)

data class LocalOcrResult(
    val fullText: String,
    val blocks: List<OcrBlockBox>,
    val docType: DocumentType,
    val suggestedFilename: String,
    val entities: ExtractedEntities
)

/**
 * On-device OCR engine backed by Google ML Kit Text Recognition.
 * Preserves reading order, line structure, and normalized bounding boxes (used for searchable PDF layers),
 * plus offline entity extraction, document classification, and smart filename generation.
 */
@Singleton
class MlKitOcrEngine @Inject constructor() {

    private val latinRecognizer by lazy {
        TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
    }

    suspend fun recognizeBitmap(bitmap: Bitmap): LocalOcrResult {
        val image = InputImage.fromBitmap(bitmap, 0)
        val visionText = latinRecognizer.process(image).await()

        val w = bitmap.width.coerceAtLeast(1).toFloat()
        val h = bitmap.height.coerceAtLeast(1).toFloat()

        // Preserve top-to-bottom, left-to-right reading order
        val orderedBlocks = visionText.textBlocks
            .sortedWith(compareBy({ it.boundingBox?.top ?: 0 }, { it.boundingBox?.left ?: 0 }))

        val blockBoxes = orderedBlocks.mapNotNull { blk ->
            val rect = blk.boundingBox ?: return@mapNotNull null
            OcrBlockBox(
                text = blk.text,
                leftNorm = (rect.left / w).coerceIn(0f, 1f),
                topNorm = (rect.top / h).coerceIn(0f, 1f),
                rightNorm = (rect.right / w).coerceIn(0f, 1f),
                bottomNorm = (rect.bottom / h).coerceIn(0f, 1f)
            )
        }

        val structuredText = orderedBlocks.joinToString("\n\n") { block ->
            block.lines.joinToString("\n") { it.text }
        }.trim()

        val docType = classifyDocument(structuredText)
        val entities = extractEntities(structuredText)
        val filename = suggestSmartFilename(structuredText, docType)

        return LocalOcrResult(
            fullText = structuredText,
            blocks = blockBoxes,
            docType = docType,
            suggestedFilename = filename,
            entities = entities
        )
    }

    companion object {
        private val EMAIL_REGEX = Regex("[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}")
        private val PHONE_REGEX = Regex("(?:\\+?\\d{1,3}[\\s.-]?)?(?:\\(\\d{2,4}\\)|\\d{2,4})[\\s.-]?\\d{3,4}[\\s.-]?\\d{3,4}")
        private val DATE_REGEX = Regex("\\b(?:\\d{4}[-/]\\d{1,2}[-/]\\d{1,2}|\\d{1,2}[-/]\\d{1,2}[-/]\\d{2,4}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\\s+\\d{1,2},?\\s+\\d{4})\\b", RegexOption.IGNORE_CASE)
        private val AMOUNT_REGEX = Regex("(?:[$€£₹]|USD|EUR|INR)\\s?\\d{1,3}(?:,\\d{3})*(?:\\.\\d{2})?")

        fun extractEntities(text: String): ExtractedEntities = ExtractedEntities(
            emails = EMAIL_REGEX.findAll(text).map { it.value }.distinct().toList(),
            phones = PHONE_REGEX.findAll(text).map { it.value.trim() }.filter { it.count(Char::isDigit) >= 7 }.distinct().toList(),
            dates = DATE_REGEX.findAll(text).map { it.value }.distinct().toList(),
            amounts = AMOUNT_REGEX.findAll(text).map { it.value }.distinct().toList()
        )

        fun classifyDocument(text: String): DocumentType {
            val lower = text.lowercase()
            return when {
                lower.contains("invoice") || lower.contains("bill to") || lower.contains("amount due") -> DocumentType.INVOICE
                lower.contains("receipt") || lower.contains("subtotal") || lower.contains("cashier") -> DocumentType.RECEIPT
                lower.contains("agreement") || lower.contains("party") || lower.contains("whereas") || lower.contains("contract") -> DocumentType.CONTRACT
                lower.contains("passport") || lower.contains("driver license") || lower.contains("date of birth") -> DocumentType.ID_DOCUMENT
                lower.contains("certificate") || lower.contains("awarded to") -> DocumentType.CERTIFICATE
                EMAIL_REGEX.containsMatchIn(text) && text.lines().size <= 10 -> DocumentType.BUSINESS_CARD
                lower.contains("application") || lower.contains("signature") && lower.contains("date:") -> DocumentType.FORM
                text.lines().count { it.trim().startsWith("-") || it.trim().startsWith("•") } >= 3 -> DocumentType.NOTES
                else -> DocumentType.GENERAL
            }
        }

        fun suggestSmartFilename(text: String, type: DocumentType): String {
            val year = Regex("\\b(20\\d{2})\\b").find(text)?.groupValues?.get(1) ?: "2026"
            val invoiceNum = Regex("(?:inv|invoice|#)[\\s#:.-]*([A-Z0-9-]{3,12})", RegexOption.IGNORE_CASE)
                .find(text)?.groupValues?.get(1)

            val candidate = when {
                type == DocumentType.INVOICE && invoiceNum != null -> "Invoice_${year}_$invoiceNum"
                type == DocumentType.RECEIPT -> {
                    val merchant = text.lines()
                        .map { it.trim() }
                        .firstOrNull { line ->
                            line.length in 3..32 &&
                                !Regex("^(receipt|subtotal|total|tax|date|cashier|pos)\\b", RegexOption.IGNORE_CASE).containsMatchIn(line) &&
                                !line.contains("$")
                        }
                        ?.replace(Regex("[^A-Za-z0-9]+"), "_")
                        ?.trim('_')
                    "Receipt_${merchant ?: "Expense"}_$year"
                }
                else -> "${type.label.replace(" ", "_")}_$year"
            }
            return "$candidate.pdf"
        }
    }
}
