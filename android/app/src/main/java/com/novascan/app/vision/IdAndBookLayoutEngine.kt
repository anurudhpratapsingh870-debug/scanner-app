package com.novascan.app.vision

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Native Android ID Card Two-Side A4 Compositor & Book Spread Auto-Splitter.
 */
@Singleton
class IdAndBookLayoutEngine @Inject constructor() {

    fun composeTwoSideIdSheet(
        front: Bitmap,
        back: Bitmap,
        sheetWidth: Int = 1240,
        sheetHeight: Int = 1754,
        showCutMarks: Boolean = true
    ): Bitmap {
        val output = Bitmap.createBitmap(sheetWidth, sheetHeight, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(output)
        canvas.drawColor(Color.WHITE)

        val (frontRect, backRect) = computeIdCardRects(sheetWidth, sheetHeight)
        val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#D4D4D8")
            style = Paint.Style.STROKE
            strokeWidth = 3f
        }
        val labelPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#52525B")
            textSize = 24f
            textAlign = Paint.Align.CENTER
        }
        val cutPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#A1A1AA")
            strokeWidth = 2.5f
        }

        fun drawCard(bmp: Bitmap, dest: Rect, label: String) {
            canvas.drawBitmap(bmp, null, dest, Paint(Paint.FILTER_BITMAP_FLAG))
            canvas.drawRoundRect(RectF(dest), 16f, 16f, borderPaint)
            canvas.drawText(label, dest.exactCenterX(), dest.top - 18f, labelPaint)
            if (showCutMarks) {
                val m = 20f
                val pad = 12f
                val l = dest.left - pad
                val r = dest.right + pad
                val t = dest.top - pad
                val b = dest.bottom + pad
                canvas.drawLine(l, t, l + m, t, cutPaint)
                canvas.drawLine(l, t, l, t + m, cutPaint)
                canvas.drawLine(r, t, r - m, t, cutPaint)
                canvas.drawLine(r, t, r, t + m, cutPaint)
                canvas.drawLine(l, b, l + m, b, cutPaint)
                canvas.drawLine(l, b, l, b - m, cutPaint)
                canvas.drawLine(r, b, r - m, b, cutPaint)
                canvas.drawLine(r, b, r, b - m, cutPaint)
            }
        }

        drawCard(front, frontRect, "FRONT SIDE")
        drawCard(back, backRect, "BACK SIDE")
        return output
    }

    fun splitBookSpread(
        spread: Bitmap,
        splitRatio: Float = 0.5f,
        gutterTrimRatio: Float = 0.015f
    ): Pair<Bitmap, Bitmap> {
        val clampedSplit = splitRatio.coerceIn(0.25f, 0.75f)
        val clampedGutter = gutterTrimRatio.coerceIn(0f, 0.06f)
        val splitX = (spread.width * clampedSplit).roundToInt()
        val gutterPx = (spread.width * clampedGutter).roundToInt()

        val leftW = max(1, splitX - gutterPx)
        val rightX = min(spread.width - 1, splitX + gutterPx)
        val rightW = max(1, spread.width - rightX)

        val leftBmp = Bitmap.createBitmap(spread, 0, 0, leftW, spread.height)
        val rightBmp = Bitmap.createBitmap(spread, rightX, 0, rightW, spread.height)
        return leftBmp to rightBmp
    }

    companion object {
        fun computeIdCardRects(
            sheetWidth: Int,
            sheetHeight: Int,
            cardAspect: Float = 1.586f
        ): Pair<Rect, Rect> {
            val maxW = (sheetWidth * 0.68f).roundToInt()
            val maxH = (sheetHeight * 0.34f).roundToInt()
            var cardW = maxW
            var cardH = (cardW / cardAspect).roundToInt()
            if (cardH > maxH) {
                cardH = maxH
                cardW = (cardH * cardAspect).roundToInt()
            }
            val x = (sheetWidth - cardW) / 2
            val gap = (sheetHeight * 0.08f).roundToInt()
            val startY = (sheetHeight - (cardH * 2 + gap)) / 2
            return Rect(x, startY, x + cardW, startY + cardH) to
                Rect(x, startY + cardH + gap, x + cardW, startY + cardH * 2 + gap)
        }
    }
}
