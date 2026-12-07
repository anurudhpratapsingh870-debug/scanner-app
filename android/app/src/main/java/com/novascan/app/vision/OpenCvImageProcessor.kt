package com.novascan.app.vision

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import androidx.exifinterface.media.ExifInterface
import com.novascan.app.domain.CaptureQualityReport
import com.novascan.app.domain.FilterPreset
import com.novascan.app.domain.ImageAdjustments
import com.novascan.app.domain.NormalizedPoint
import com.novascan.app.domain.QuadPoints
import org.opencv.android.Utils
import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.MatOfDouble
import org.opencv.core.MatOfPoint
import org.opencv.core.MatOfPoint2f
import org.opencv.core.Point
import org.opencv.core.Scalar
import org.opencv.core.Size
import org.opencv.imgproc.Imgproc
import java.io.File
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

data class QuadDetectionResult(
    val quad: QuadPoints,
    val confidence: Float,
    val detected: Boolean
)

/**
 * Production OpenCV computer vision pipeline for NOVA SCAN.
 * Performs EXIF orientation correction, noise reduction, Canny + contour boundary detection,
 * 4-point perspective warp, shadow removal, CLAHE, adaptive thresholding, unsharp masking,
 * and all 11 scan enhancement filters non-destructively from the full-resolution source file.
 */
@Singleton
class OpenCvImageProcessor @Inject constructor() {

    fun decodeOrientedBitmap(imageFile: File, maxDimension: Int = 3200): Bitmap {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(imageFile.absolutePath, bounds)

        var sampleSize = 1
        while (bounds.outWidth / sampleSize > maxDimension || bounds.outHeight / sampleSize > maxDimension) {
            sampleSize *= 2
        }

        val decodeOpts = BitmapFactory.Options().apply {
            inSampleSize = sampleSize
            inPreferredConfig = Bitmap.Config.ARGB_8888
        }
        val raw = requireNotNull(BitmapFactory.decodeFile(imageFile.absolutePath, decodeOpts)) {
            "Could not decode image at ${imageFile.absolutePath}"
        }

        val exif = runCatching { androidx.exifinterface.media.ExifInterface(imageFile.absolutePath) }.getOrNull()
        val orientation = exif?.getAttributeInt(
            androidx.exifinterface.media.ExifInterface.TAG_ORIENTATION,
            androidx.exifinterface.media.ExifInterface.ORIENTATION_NORMAL
        ) ?: androidx.exifinterface.media.ExifInterface.ORIENTATION_NORMAL

        val degrees = when (orientation) {
            androidx.exifinterface.media.ExifInterface.ORIENTATION_ROTATE_90 -> 90f
            androidx.exifinterface.media.ExifInterface.ORIENTATION_ROTATE_180 -> 180f
            androidx.exifinterface.media.ExifInterface.ORIENTATION_ROTATE_270 -> 270f
            else -> 0f
        }
        if (degrees == 0f) return raw

        val matrix = Matrix().apply { postRotate(degrees) }
        val rotated = Bitmap.createBitmap(raw, 0, 0, raw.width, raw.height, matrix, true)
        if (rotated != raw) raw.recycle()
        return rotated
    }

    /**
     * Real-time document boundary detection on a grayscale or RGBA Mat.
     */
    fun detectDocumentQuad(inputMat: Mat): QuadDetectionResult {
        val srcW = inputMat.cols().toFloat()
        val srcH = inputMat.rows().toFloat()
        if (srcW <= 0f || srcH <= 0f) {
            return QuadDetectionResult(QuadPoints(), 0f, false)
        }

        val targetW = 360.0
        val scale = targetW / srcW.toDouble()
        val resized = Mat()
        Imgproc.resize(inputMat, resized, Size(targetW, max(120.0, srcH * scale)))

        val gray = Mat()
        if (resized.channels() >= 3) {
            Imgproc.cvtColor(resized, gray, Imgproc.COLOR_RGBA2GRAY)
        } else {
            resized.copyTo(gray)
        }

        val blurred = Mat()
        Imgproc.GaussianBlur(gray, blurred, Size(5.0, 5.0), 0.0)

        val edges = Mat()
        Imgproc.Canny(blurred, edges, 55.0, 150.0)

        val kernel = Imgproc.getStructuringElement(Imgproc.MORPH_RECT, Size(5.0, 5.0))
        Imgproc.dilate(edges, edges, kernel)

        val contours = ArrayList<MatOfPoint>()
        val hierarchy = Mat()
        Imgproc.findContours(edges, contours, hierarchy, Imgproc.RETR_EXTERNAL, Imgproc.CHAIN_APPROX_SIMPLE)

        val frameArea = resized.cols().toDouble() * resized.rows().toDouble()
        var bestQuad: Array<Point>? = null
        var bestArea = 0.0

        for (contour in contours) {
            val area = Imgproc.contourArea(contour)
            if (area < frameArea * 0.14) continue

            val contour2f = MatOfPoint2f(*contour.toArray())
            val peri = Imgproc.arcLength(contour2f, true)
            val approx = MatOfPoint2f()
            Imgproc.approxPolyDP(contour2f, approx, 0.025 * peri, true)

            if (approx.rows() == 4 && area > bestArea) {
                val pts = approx.toArray()
                if (Imgproc.isContourConvex(MatOfPoint(*pts))) {
                    bestArea = area
                    bestQuad = pts
                }
            }
            contour2f.release()
            approx.release()
        }

        contours.forEach { it.release() }
        hierarchy.release()
        kernel.release()
        edges.release()
        blurred.release()
        gray.release()
        val rw = resized.cols().toFloat()
        val rh = resized.rows().toFloat()
        resized.release()

        if (bestQuad == null) {
            return QuadDetectionResult(QuadPoints(), 0f, false)
        }

        val ordered = orderCorners(bestQuad)
        val quad = QuadPoints(
            topLeft = NormalizedPoint((ordered[0].x / rw).toFloat().coerceIn(0f, 1f), (ordered[0].y / rh).toFloat().coerceIn(0f, 1f)),
            topRight = NormalizedPoint((ordered[1].x / rw).toFloat().coerceIn(0f, 1f), (ordered[1].y / rh).toFloat().coerceIn(0f, 1f)),
            bottomRight = NormalizedPoint((ordered[2].x / rw).toFloat().coerceIn(0f, 1f), (ordered[2].y / rh).toFloat().coerceIn(0f, 1f)),
            bottomLeft = NormalizedPoint((ordered[3].x / rw).toFloat().coerceIn(0f, 1f), (ordered[3].y / rh).toFloat().coerceIn(0f, 1f))
        )
        val confidence = ((bestArea / frameArea).toFloat() * 1.25f).coerceIn(0.35f, 0.99f)
        return QuadDetectionResult(quad, confidence, true)
    }

    /**
     * Evaluates motion blur (Laplacian variance), low-light exposure, and specular glare.
     */
    fun assessCaptureQuality(grayMat: Mat): CaptureQualityReport {
        val lap = Mat()
        Imgproc.Laplacian(grayMat, lap, CvType.CV_64F)
        val meanLap = MatOfDouble()
        val stdLap = MatOfDouble()
        Core.meanStdDev(lap, meanLap, stdLap)
        val stdVal = stdLap.toArray().firstOrNull() ?: 0.0
        val sharpScore = stdVal * stdVal
        lap.release()
        meanLap.release()
        stdLap.release()

        val meanScalar = Core.mean(grayMat)
        val meanLuminance = meanScalar.`val`[0]

        val glareMask = Mat()
        Imgproc.threshold(grayMat, glareMask, 246.0, 255.0, Imgproc.THRESH_BINARY)
        val glarePixels = Core.countNonZero(glareMask)
        val totalPixels = max(1, grayMat.rows() * grayMat.cols())
        val glareFraction = glarePixels.toDouble() / totalPixels.toDouble()
        glareMask.release()

        val isBlurry = sharpScore < 75.0
        val isLowLight = meanLuminance < 52.0
        val hasGlare = glareFraction > 0.14

        val guidance = when {
            isLowLight -> "Low light detected — turn on flash or move to brighter light"
            hasGlare -> "Glare detected — tilt slightly to reduce reflections"
            isBlurry -> "Hold steady — focus stabilizing"
            else -> "Document clear and aligned"
        }

        return CaptureQualityReport(
            sharpScore = sharpScore,
            meanLuminance = meanLuminance,
            glareFraction = glareFraction,
            isBlurry = isBlurry,
            isLowLight = isLowLight,
            hasGlare = hasGlare,
            guidance = guidance
        )
    }

    /**
     * Non-destructive full image processing pipeline:
     * 1. Perspective warp from original capture
     * 2. User rotation (0/90/180/270)
     * 3. Selected scan filter (all 11 presets)
     * 4. Manual brightness / contrast / saturation / sharpness adjustments
     */
    fun processDocumentPage(
        sourceBitmap: Bitmap,
        quad: QuadPoints,
        rotationDegrees: Int,
        filter: FilterPreset,
        adjustments: ImageAdjustments
    ): Bitmap {
        val rgba = Mat()
        Utils.bitmapToMat(sourceBitmap, rgba)

        val bgr = Mat()
        Imgproc.cvtColor(rgba, bgr, Imgproc.COLOR_RGBA2BGR)
        rgba.release()

        val warped = warpPerspective(bgr, quad)
        bgr.release()

        val rotated = rotateMat(warped, rotationDegrees)
        if (rotated !== warped) warped.release()

        val filtered = applyFilterPreset(rotated, filter, adjustments.threshold)
        if (filtered !== rotated) rotated.release()

        val adjusted = applyManualAdjustments(filtered, adjustments)
        if (adjusted !== filtered) filtered.release()

        val outRgba = Mat()
        if (adjusted.channels() == 1) {
            Imgproc.cvtColor(adjusted, outRgba, Imgproc.COLOR_GRAY2RGBA)
        } else {
            Imgproc.cvtColor(adjusted, outRgba, Imgproc.COLOR_BGR2RGBA)
        }
        adjusted.release()

        val outBitmap = Bitmap.createBitmap(outRgba.cols(), outRgba.rows(), Bitmap.Config.ARGB_8888)
        Utils.matToBitmap(outRgba, outBitmap)
        outRgba.release()
        return outBitmap
    }

    private fun warpPerspective(src: Mat, quad: QuadPoints): Mat {
        val w = src.cols().toDouble()
        val h = src.rows().toDouble()
        val tl = Point(quad.topLeft.x * w, quad.topLeft.y * h)
        val tr = Point(quad.topRight.x * w, quad.topRight.y * h)
        val br = Point(quad.bottomRight.x * w, quad.bottomRight.y * h)
        val bl = Point(quad.bottomLeft.x * w, quad.bottomLeft.y * h)

        val topW = hypot(tr.x - tl.x, tr.y - tl.y)
        val bottomW = hypot(br.x - bl.x, br.y - bl.y)
        val leftH = hypot(bl.x - tl.x, bl.y - tl.y)
        val rightH = hypot(br.x - tr.x, br.y - tr.y)

        val dstW = max(240, max(topW, bottomW).roundToInt())
        val dstH = max(240, max(leftH, rightH).roundToInt())

        val srcPts = MatOfPoint2f(tl, tr, br, bl)
        val dstPts = MatOfPoint2f(
            Point(0.0, 0.0),
            Point((dstW - 1).toDouble(), 0.0),
            Point((dstW - 1).toDouble(), (dstH - 1).toDouble()),
            Point(0.0, (dstH - 1).toDouble())
        )
        val matrix = Imgproc.getPerspectiveTransform(srcPts, dstPts)
        val dst = Mat()
        Imgproc.warpPerspective(src, dst, matrix, Size(dstW.toDouble(), dstH.toDouble()), Imgproc.INTER_CUBIC)
        srcPts.release()
        dstPts.release()
        matrix.release()
        return dst
    }

    private fun rotateMat(src: Mat, degrees: Int): Mat {
        val normalized = ((degrees % 360) + 360) % 360
        if (normalized == 0) return src
        val dst = Mat()
        when (normalized) {
            90 -> Core.rotate(src, dst, Core.ROTATE_90_CLOCKWISE)
            180 -> Core.rotate(src, dst, Core.ROTATE_180)
            270 -> Core.rotate(src, dst, Core.ROTATE_90_COUNTERCLOCKWISE)
            else -> src.copyTo(dst)
        }
        return dst
    }

    private fun removeShadows(bgr: Mat): Mat {
        val channels = ArrayList<Mat>(3)
        Core.split(bgr, channels)
        val kernel = Imgproc.getStructuringElement(Imgproc.MORPH_ELLIPSE, Size(21.0, 21.0))
        val cleaned = ArrayList<Mat>(3)
        for (ch in channels) {
            val dilated = Mat()
            Imgproc.dilate(ch, dilated, kernel)
            val bg = Mat()
            Imgproc.medianBlur(dilated, bg, 21)
            val norm = Mat()
            Core.divide(ch, bg, norm, 255.0)
            cleaned.add(norm)
            dilated.release()
            bg.release()
            ch.release()
        }
        kernel.release()
        val merged = Mat()
        Core.merge(cleaned, merged)
        cleaned.forEach { it.release() }
        return merged
    }

    private fun applyFilterPreset(src: Mat, preset: FilterPreset, bwThreshold: Int): Mat {
        return when (preset) {
            FilterPreset.ORIGINAL -> src.clone()

            FilterPreset.AUTO_ENHANCE -> {
                val shadowFree = removeShadows(src)
                val out = Mat()
                shadowFree.convertTo(out, -1, 1.15, 6.0)
                shadowFree.release()
                unsharpMask(out, 0.55)
            }

            FilterPreset.DOCUMENT -> {
                val shadowFree = removeShadows(src)
                val lab = Mat()
                Imgproc.cvtColor(shadowFree, lab, Imgproc.COLOR_BGR2Lab)
                shadowFree.release()
                val planes = ArrayList<Mat>(3)
                Core.split(lab, planes)
                val clahe = Imgproc.createCLAHE(2.4, Size(8.0, 8.0))
                clahe.apply(planes[0], planes[0])
                Core.merge(planes, lab)
                planes.forEach { it.release() }
                val out = Mat()
                Imgproc.cvtColor(lab, out, Imgproc.COLOR_Lab2BGR)
                lab.release()
                unsharpMask(out, 0.65)
            }

            FilterPreset.BLACK_AND_WHITE -> {
                val gray = Mat()
                Imgproc.cvtColor(src, gray, Imgproc.COLOR_BGR2GRAY)
                val denoised = Mat()
                Imgproc.GaussianBlur(gray, denoised, Size(3.0, 3.0), 0.0)
                gray.release()
                val bw = Mat()
                val cOffset = ((bwThreshold - 140) / 8.0) + 11.0
                Imgproc.adaptiveThreshold(
                    denoised,
                    bw,
                    255.0,
                    Imgproc.ADAPTIVE_THRESH_GAUSSIAN_C,
                    Imgproc.THRESH_BINARY,
                    25,
                    cOffset
                )
                denoised.release()
                bw
            }

            FilterPreset.GRAYSCALE -> {
                val gray = Mat()
                Imgproc.cvtColor(src, gray, Imgproc.COLOR_BGR2GRAY)
                val clahe = Imgproc.createCLAHE(1.8, Size(8.0, 8.0))
                val out = Mat()
                clahe.apply(gray, out)
                gray.release()
                out
            }

            FilterPreset.COLOR -> {
                val hsv = Mat()
                Imgproc.cvtColor(src, hsv, Imgproc.COLOR_BGR2HSV)
                val planes = ArrayList<Mat>(3)
                Core.split(hsv, planes)
                planes[1].convertTo(planes[1], -1, 1.28, 0.0)
                Core.merge(planes, hsv)
                planes.forEach { it.release() }
                val out = Mat()
                Imgproc.cvtColor(hsv, out, Imgproc.COLOR_HSV2BGR)
                hsv.release()
                out
            }

            FilterPreset.MAGIC_COLOR -> {
                val shadowFree = removeShadows(src)
                val hsv = Mat()
                Imgproc.cvtColor(shadowFree, hsv, Imgproc.COLOR_BGR2HSV)
                shadowFree.release()
                val planes = ArrayList<Mat>(3)
                Core.split(hsv, planes)
                planes[1].convertTo(planes[1], -1, 1.38, 0.0)
                planes[2].convertTo(planes[2], -1, 1.12, 8.0)
                Core.merge(planes, hsv)
                planes.forEach { it.release() }
                val out = Mat()
                Imgproc.cvtColor(hsv, out, Imgproc.COLOR_HSV2BGR)
                hsv.release()
                unsharpMask(out, 0.7)
            }

            FilterPreset.PHOTO -> {
                val out = Mat()
                Imgproc.bilateralFilter(src, out, 5, 35.0, 35.0)
                out
            }

            FilterPreset.HIGH_CONTRAST -> {
                val shadowFree = removeShadows(src)
                val out = Mat()
                shadowFree.convertTo(out, -1, 1.48, -24.0)
                shadowFree.release()
                unsharpMask(out, 0.85)
            }

            FilterPreset.NATURAL -> {
                val out = Mat()
                src.convertTo(out, -1, 1.06, 4.0)
                out
            }

            FilterPreset.CLEAN_BACKGROUND -> {
                val shadowFree = removeShadows(src)
                val out = Mat()
                shadowFree.convertTo(out, -1, 1.22, 18.0)
                shadowFree.release()
                unsharpMask(out, 0.5)
            }
        }
    }

    private fun applyManualAdjustments(src: Mat, adj: ImageAdjustments): Mat {
        var current = src.clone()
        val alpha = (1.0 + adj.contrast / 100.0).coerceIn(0.2, 2.2)
        val beta = adj.brightness.toDouble()
        if (adj.contrast != 0 || adj.brightness != 0) {
            val next = Mat()
            current.convertTo(next, -1, alpha, beta)
            current.release()
            current = next
        }

        if (adj.saturation != 0 && current.channels() == 3) {
            val hsv = Mat()
            Imgproc.cvtColor(current, hsv, Imgproc.COLOR_BGR2HSV)
            val planes = ArrayList<Mat>(3)
            Core.split(hsv, planes)
            val satFactor = (1.0 + adj.saturation / 100.0).coerceIn(0.0, 2.4)
            planes[1].convertTo(planes[1], -1, satFactor, 0.0)
            Core.merge(planes, hsv)
            planes.forEach { it.release() }
            val next = Mat()
            Imgproc.cvtColor(hsv, next, Imgproc.COLOR_HSV2BGR)
            hsv.release()
            current.release()
            current = next
        }

        if (adj.sharpness > 20) {
            val strength = ((adj.sharpness - 20) / 80.0).coerceIn(0.0, 1.2)
            val sharp = unsharpMask(current, strength)
            current.release()
            current = sharp
        }
        return current
    }

    private fun unsharpMask(src: Mat, amount: Double): Mat {
        val blurred = Mat()
        Imgproc.GaussianBlur(src, blurred, Size(0.0, 0.0), 2.0)
        val dst = Mat()
        Core.addWeighted(src, 1.0 + amount, blurred, -amount, 0.0, dst)
        blurred.release()
        return dst
    }

    companion object {
        /**
         * Deterministic clockwise ordering: top-left, top-right, bottom-right, bottom-left.
         */
        fun orderCorners(points: Array<Point>): Array<Point> {
            val sortedBySum = points.sortedBy { it.x + it.y }
            val sortedByDiff = points.sortedBy { it.y - it.x }
            val tl = sortedBySum.first()
            val br = sortedBySum.last()
            val tr = sortedByDiff.first()
            val bl = sortedByDiff.last()
            return arrayOf(tl, tr, br, bl)
        }
    }
}
