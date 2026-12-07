package com.novascan.app.vision

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.math.max
import kotlin.math.roundToInt

data class NormalizedRedactionBox(
    val x: Float,
    val y: Float,
    val width: Float,
    val height: Float
)

data class FormFillStampSpec(
    val x: Float,
    val y: Float,
    val text: String,
    val colorInt: Int = Color.parseColor("#111114"),
    val isInitials: Boolean = false
)

/**
 * Permanently burns solid black PII redaction rectangles and Form Fill stamps
 * directly into page bitmaps and scrubs sensitive patterns from OCR text layers.
 */
@Singleton
class RedactionAndFormEngine @Inject constructor() {

    fun burnRedactionsAndStamps(
        source: Bitmap,
        redactions: List<NormalizedRedactionBox>,
        stamps: List<FormFillStampSpec>
    ): Bitmap {
        val mutable = source.copy(Bitmap.Config.ARGB_8888, true)
        val canvas = Canvas(mutable)
        val w = mutable.width.toFloat()
        val h = mutable.height.toFloat()

        val blackPaint = Paint().apply {
            color = Color.BLACK
            style = Paint.Style.FILL
        }
        redactions.forEach { box ->
            val left = (box.x * w).coerceIn(0f, w)
            val top = (box.y * h).coerceIn(0f, h)
            val right = ((box.x + box.width) * w).coerceIn(left + 4f, w)
            val bottom = ((box.y + box.height) * h).coerceIn(top + 4f, h)
            canvas.drawRect(left, top, right, bottom, blackPaint)
        }

        val textSizePx = max(22f, w * 0.026f)
        stamps.forEach { stamp ->
            val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = stamp.colorInt
                textSize = if (stamp.isInitials) textSizePx * 1.2f else textSizePx
                typeface = if (stamp.isInitials) {
                    Typeface.create(Typeface.SERIF, Typeface.BOLD_ITALIC)
                } else {
                    Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD)
                }
            }
            canvas.drawText(stamp.text, stamp.x * w, (stamp.y * h).roundToInt().toFloat(), paint)
        }
        return mutable
    }

    companion object {
        private val PII_PATTERNS = listOf(
            Regex("\\b\\d{3}-\\d{2}-\\d{4}\\b"),
            Regex("\\b(?:\\d{4}[-\\s]?){3}\\d{4}\\b"),
            Regex("\\b\\d{4}\\s\\d{4}\\s\\d{4}\\b"),
            Regex("\\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}\\b"),
            Regex("(?:\\+?\\d{1,3}[\\s.-]?)?\\(?\\d{3}\\)?[\\s.-]\\d{3}[\\s.-]\\d{4}\\b")
        )

        fun detectSensitiveMatches(ocrText: String): List<String> =
            PII_PATTERNS.flatMap { rx -> rx.findAll(ocrText).map { it.value }.toList() }.distinct()

        fun scrubPiiFromOcr(ocrText: String): String {
            var cleaned = ocrText
            PII_PATTERNS.forEach { rx -> cleaned = cleaned.replace(rx, "[REDACTED]") }
            return cleaned
        }
    }
}
