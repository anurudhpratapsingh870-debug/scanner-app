package com.novascan.app.pdf

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.pdf.PdfDocument
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import com.novascan.app.data.local.DocumentWithPages
import com.novascan.app.domain.PdfExportOptions
import com.novascan.app.domain.PdfPageSize
import com.novascan.app.ocr.OcrBlockBox
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Native Android PDF Engine powered by android.graphics.pdf.PdfDocument and PdfRenderer.
 * Supports multi-page creation, A4/A3/Letter/Legal/Auto sizing, compression presets,
 * aligned invisible OCR text layers, watermarks, headers/footers, page numbers,
 * digital signature stamping, PDF merging, PDF range splitting, PDF-to-image export,
 * and atomic temp-file -> rename writes to guarantee zero corrupted output files.
 */
@Singleton
class NativePdfEngine @Inject constructor(
    @ApplicationContext private val context: Context
) {
    private val json = Json { ignoreUnknownKeys = true }

    private fun exportDir(): File = File(context.cacheDir, "exports").apply { mkdirs() }

    suspend fun exportDocumentToPdf(
        docWithPages: DocumentWithPages,
        options: PdfExportOptions,
        signatureBitmap: Bitmap? = null
    ): File = withContext(Dispatchers.IO) {
        val dir = exportDir()
        val safeTitle = docWithPages.document.title
            .removeSuffix(".pdf")
            .replace(Regex("[^A-Za-z0-9._-]"), "_")
        val targetFile = File(dir, "$safeTitle.pdf")
        val tempFile = File(dir, "$safeTitle.pdf.tmp")

        val pdf = PdfDocument()
        val pages = docWithPages.orderedPages

        try {
            pages.forEachIndexed { idx, pageEntity ->
                val rawBitmap = BitmapFactory.decodeFile(pageEntity.processedImagePath)
                    ?: BitmapFactory.decodeFile(pageEntity.originalImagePath)
                    ?: return@forEachIndexed

                val compressedBitmap = reencodeBitmapForQuality(
                    rawBitmap,
                    options.quality.maxEdgePx,
                    options.quality.jpegQuality
                )
                if (compressedBitmap !== rawBitmap) rawBitmap.recycle()

                val pageWidthPt: Int
                val pageHeightPt: Int
                if (options.pageSize == PdfPageSize.AUTO) {
                    val scale = 595f / compressedBitmap.width.coerceAtLeast(1)
                    pageWidthPt = 595
                    pageHeightPt = (compressedBitmap.height * scale).roundToInt().coerceIn(320, 1400)
                } else {
                    pageWidthPt = options.pageSize.widthPt
                    pageHeightPt = options.pageSize.heightPt
                }

                val pageInfo = PdfDocument.PageInfo.Builder(pageWidthPt, pageHeightPt, idx + 1).create()
                val pdfPage = pdf.startPage(pageInfo)
                val canvas = pdfPage.canvas
                canvas.drawColor(Color.WHITE)

                val margin = 20
                val availW = pageWidthPt - margin * 2
                val availH = pageHeightPt - margin * 2
                val ratio = min(
                    availW.toFloat() / compressedBitmap.width.coerceAtLeast(1),
                    availH.toFloat() / compressedBitmap.height.coerceAtLeast(1)
                )
                val drawW = (compressedBitmap.width * ratio).roundToInt()
                val drawH = (compressedBitmap.height * ratio).roundToInt()
                val left = (pageWidthPt - drawW) / 2
                val top = (pageHeightPt - drawH) / 2

                // 1. Aligned invisible OCR text layer for Searchable PDFs
                if (options.searchableOcrLayer && pageEntity.ocrText.isNotBlank()) {
                    val ocrPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                        color = Color.argb(1, 0, 0, 0)
                        textSize = 9f
                    }
                    val blocks = runCatching {
                        json.decodeFromString<List<OcrBlockBox>>(pageEntity.ocrBlocksJson)
                    }.getOrDefault(emptyList())

                    if (blocks.isNotEmpty()) {
                        blocks.forEach { blk ->
                            val bx = left + blk.leftNorm * drawW
                            val by = top + blk.topNorm * drawH + 10f
                            canvas.drawText(blk.text.replace('\n', ' '), bx, by, ocrPaint)
                        }
                    } else {
                        var yCursor = top + 16f
                        pageEntity.ocrText.lines().take(70).forEach { line ->
                            canvas.drawText(line, left + 8f, yCursor, ocrPaint)
                            yCursor += 11f
                        }
                    }
                }

                // 2. Enhanced scanned page image
                canvas.drawBitmap(
                    compressedBitmap,
                    null,
                    Rect(left, top, left + drawW, top + drawH),
                    Paint(Paint.FILTER_BITMAP_FLAG)
                )
                compressedBitmap.recycle()

                // 3. Optional digital signature stamp on final page
                if (signatureBitmap != null && idx == pages.lastIndex) {
                    val sigW = (drawW * 0.28f).roundToInt().coerceAtLeast(80)
                    val sigH = (sigW * (signatureBitmap.height.toFloat() / signatureBitmap.width.coerceAtLeast(1))).roundToInt()
                    val sigLeft = left + drawW - sigW - 18
                    val sigTop = top + drawH - sigH - 28
                    canvas.drawBitmap(
                        signatureBitmap,
                        null,
                        Rect(sigLeft, sigTop, sigLeft + sigW, sigTop + sigH),
                        Paint(Paint.FILTER_BITMAP_FLAG)
                    )
                }

                // 4. Optional Header, Footer & Page Numbering
                val metaPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                    color = Color.rgb(90, 90, 100)
                    textSize = 8.5f
                }
                if (options.headerText.isNotBlank()) {
                    canvas.drawText(options.headerText, margin.toFloat(), 14f, metaPaint)
                }
                if (options.footerText.isNotBlank()) {
                    canvas.drawText(options.footerText, margin.toFloat(), pageHeightPt - 7f, metaPaint)
                }
                if (options.includePageNumbers) {
                    val label = "Page ${idx + 1} of ${pages.size}"
                    val textW = metaPaint.measureText(label)
                    canvas.drawText(label, pageWidthPt - margin - textW, pageHeightPt - 7f, metaPaint)
                }

                // 5. Optional Diagonal Watermark
                if (!options.watermarkText.isNullOrBlank()) {
                    canvas.save()
                    canvas.rotate(-35f, pageWidthPt / 2f, pageHeightPt / 2f)
                    val wmPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                        color = Color.argb((options.watermarkOpacity * 255).roundToInt().coerceIn(15, 160), 110, 30, 18)
                        textSize = 44f
                        textAlign = Paint.Align.CENTER
                        isFakeBoldText = true
                    }
                    canvas.drawText(options.watermarkText, pageWidthPt / 2f, pageHeightPt / 2f, wmPaint)
                    canvas.restore()
                }

                pdf.finishPage(pdfPage)
            }

            writePdfAtomically(pdf, tempFile, targetFile)
            targetFile
        } finally {
            pdf.close()
            if (tempFile.exists()) tempFile.delete()
        }
    }

    /**
     * Merges multiple Documents into one consolidated PDF file atomically.
     */
    suspend fun mergeDocumentsToPdf(
        docs: List<DocumentWithPages>,
        outputTitle: String = "NovaScan_Merged_${System.currentTimeMillis()}",
        options: PdfExportOptions = PdfExportOptions()
    ): File = withContext(Dispatchers.IO) {
        require(docs.isNotEmpty()) { "Select at least one document to merge" }
        val combinedPages = docs.flatMap { it.orderedPages }.mapIndexed { index, page ->
            page.copy(pageNumber = index + 1)
        }
        val mergedDoc = DocumentWithPages(
            document = docs.first().document.copy(title = "$outputTitle.pdf"),
            pages = combinedPages
        )
        exportDocumentToPdf(mergedDoc, options)
    }

    /**
     * Splits specific 1-based page ranges (e.g., "1-2, 4") from an existing PDF file via PdfRenderer + PdfDocument.
     */
    suspend fun splitPdfByRanges(
        sourcePdf: File,
        pageRangeSpec: String,
        outputTitle: String
    ): File = withContext(Dispatchers.IO) {
        val dir = exportDir()
        val safeTitle = outputTitle.removeSuffix(".pdf").replace(Regex("[^A-Za-z0-9._-]"), "_")
        val targetFile = File(dir, "$safeTitle.pdf")
        val tempFile = File(dir, "$safeTitle.pdf.tmp")

        val outPdf = PdfDocument()
        try {
            ParcelFileDescriptor.open(sourcePdf, ParcelFileDescriptor.MODE_READ_ONLY).use { pfd ->
                PdfRenderer(pfd).use { renderer ->
                    val indices = parsePageRanges(pageRangeSpec, renderer.pageCount)
                    require(indices.isNotEmpty()) {
                        "No valid pages in range '$pageRangeSpec' (document has ${renderer.pageCount} pages)"
                    }
                    indices.forEachIndexed { outIdx, pageIndex ->
                        renderer.openPage(pageIndex).use { srcPage ->
                            val bitmap = Bitmap.createBitmap(srcPage.width * 2, srcPage.height * 2, Bitmap.Config.ARGB_8888)
                            bitmap.eraseColor(Color.WHITE)
                            srcPage.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_PRINT)

                            val pageInfo = PdfDocument.PageInfo.Builder(srcPage.width, srcPage.height, outIdx + 1).create()
                            val dstPage = outPdf.startPage(pageInfo)
                            dstPage.canvas.drawBitmap(
                                bitmap,
                                null,
                                Rect(0, 0, srcPage.width, srcPage.height),
                                Paint(Paint.FILTER_BITMAP_FLAG)
                            )
                            outPdf.finishPage(dstPage)
                            bitmap.recycle()
                        }
                    }
                }
            }
            writePdfAtomically(outPdf, tempFile, targetFile)
            targetFile
        } finally {
            outPdf.close()
            if (tempFile.exists()) tempFile.delete()
        }
    }

    /**
     * Exports every page of a document as individual JPEG or PNG image files.
     */
    suspend fun exportDocumentPagesToImages(
        docWithPages: DocumentWithPages,
        format: Bitmap.CompressFormat = Bitmap.CompressFormat.JPEG,
        quality: Int = 92
    ): List<File> = withContext(Dispatchers.IO) {
        val dir = exportDir()
        val ext = if (format == Bitmap.CompressFormat.PNG) "png" else "jpg"
        val base = docWithPages.document.title.removeSuffix(".pdf").replace(Regex("[^A-Za-z0-9._-]"), "_")
        docWithPages.orderedPages.mapNotNull { page ->
            val bmp = BitmapFactory.decodeFile(page.processedImagePath) ?: return@mapNotNull null
            val out = File(dir, "${base}_p${page.pageNumber}.$ext")
            FileOutputStream(out).use { fos ->
                bmp.compress(format, quality, fos)
                fos.fd.sync()
            }
            bmp.recycle()
            out
        }
    }

    suspend fun renderPdfPageToBitmap(pdfFile: File, pageIndex: Int, targetWidthPx: Int = 1200): Bitmap =
        withContext(Dispatchers.IO) {
            ParcelFileDescriptor.open(pdfFile, ParcelFileDescriptor.MODE_READ_ONLY).use { pfd ->
                PdfRenderer(pfd).use { renderer ->
                    require(pageIndex in 0 until renderer.pageCount) {
                        "Invalid PDF page index $pageIndex (pageCount=${renderer.pageCount})"
                    }
                    renderer.openPage(pageIndex).use { page ->
                        val scale = targetWidthPx.toFloat() / page.width.coerceAtLeast(1)
                        val height = (page.height * scale).roundToInt().coerceAtLeast(1)
                        val bitmap = Bitmap.createBitmap(targetWidthPx, height, Bitmap.Config.ARGB_8888)
                        bitmap.eraseColor(Color.WHITE)
                        page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                        bitmap
                    }
                }
            }
        }

    private fun writePdfAtomically(pdf: PdfDocument, tempFile: File, targetFile: File) {
        FileOutputStream(tempFile).use { out ->
            pdf.writeTo(out)
            out.fd.sync()
        }
        if (targetFile.exists()) targetFile.delete()
        check(tempFile.renameTo(targetFile)) { "Atomic PDF rename failed" }
    }

    private fun reencodeBitmapForQuality(src: Bitmap, maxEdge: Int, jpegQuality: Int): Bitmap {
        val longest = maxOf(src.width, src.height)
        val scaled = if (longest > maxEdge) {
            val factor = maxEdge.toFloat() / longest
            Bitmap.createScaledBitmap(
                src,
                (src.width * factor).roundToInt().coerceAtLeast(1),
                (src.height * factor).roundToInt().coerceAtLeast(1),
                true
            )
        } else {
            src
        }
        val baos = ByteArrayOutputStream()
        scaled.compress(Bitmap.CompressFormat.JPEG, jpegQuality, baos)
        val bytes = baos.toByteArray()
        val decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
        if (scaled !== src) scaled.recycle()
        return decoded ?: src
    }

    companion object {
        /**
         * Parses 1-based page range strings like "1, 3-5, 2" into deduplicated 0-based page indices.
         */
        fun parsePageRanges(spec: String, totalPages: Int): List<Int> {
            if (totalPages <= 0) return emptyList()
            val result = LinkedHashSet<Int>()
            spec.split(",").forEach { raw ->
                val part = raw.trim()
                if (part.isEmpty()) return@forEach
                if (part.contains("-")) {
                    val bounds = part.split("-").mapNotNull { it.trim().toIntOrNull() }
                    if (bounds.size == 2) {
                        val start = minOf(bounds[0], bounds[1]).coerceIn(1, totalPages)
                        val end = maxOf(bounds[0], bounds[1]).coerceIn(1, totalPages)
                        for (p in start..end) result.add(p - 1)
                    }
                } else {
                    val num = part.toIntOrNull()
                    if (num != null && num in 1..totalPages) {
                        result.add(num - 1)
                    }
                }
            }
            return result.toList()
        }
    }
}
