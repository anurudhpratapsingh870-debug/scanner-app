package com.novascan.app.camera

import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import com.novascan.app.domain.CaptureQualityReport
import com.novascan.app.domain.QuadPoints
import com.novascan.app.vision.OpenCvImageProcessor
import org.opencv.core.CvType
import org.opencv.core.Mat
import kotlin.math.hypot

data class LiveScanFrameState(
    val quad: QuadPoints = QuadPoints(),
    val detected: Boolean = false,
    val confidence: Float = 0f,
    val stabilityProgress: Float = 0f,
    val shouldAutoCapture: Boolean = false,
    val quality: CaptureQualityReport = CaptureQualityReport(
        sharpScore = 0.0,
        meanLuminance = 128.0,
        glareFraction = 0.0,
        isBlurry = false,
        isLowLight = false,
        hasGlare = false,
        guidance = "Point camera at a document"
    )
)

/**
 * CameraX ImageAnalysis.Analyzer running real-time edge/quad detection and capture quality checks
 * on the Y (luminance) plane. Never saves this low-res frame as the final image; instead triggers
 * CameraX ImageCapture for full-resolution sensor capture when stable.
 */
class DocumentAnalyzer(
    private val processor: OpenCvImageProcessor,
    private val autoCaptureEnabledProvider: () -> Boolean,
    private val onStateUpdated: (LiveScanFrameState) -> Unit
) : ImageAnalysis.Analyzer {

    private var lastAnalyzedMs = 0L
    private var previousQuad: QuadPoints? = null
    private var stableFrames = 0

    override fun analyze(image: ImageProxy) {
        val now = System.currentTimeMillis()
        if (now - lastAnalyzedMs < 140L) {
            image.close()
            return
        }
        lastAnalyzedMs = now

        val yPlane = image.planes.firstOrNull()
        if (yPlane == null) {
            image.close()
            return
        }

        val buffer = yPlane.buffer
        val rowStride = yPlane.rowStride
        val width = image.width
        val height = image.height
        val bytes = ByteArray(buffer.remaining())
        buffer.get(bytes)

        val gray = Mat(height, width, CvType.CV_8UC1)
        if (rowStride == width) {
            gray.put(0, 0, bytes)
        } else {
            val packed = ByteArray(width * height)
            for (r in 0 until height) {
                System.arraycopy(bytes, r * rowStride, packed, r * width, width)
            }
            gray.put(0, 0, packed)
        }

        try {
            val detection = processor.detectDocumentQuad(gray)
            val quality = processor.assessCaptureQuality(gray)

            val isGoodQuality = !quality.isBlurry && !quality.isLowLight && detection.detected && detection.confidence >= 0.42f
            if (isGoodQuality && previousQuad != null && quadDelta(previousQuad!!, detection.quad) < 0.025f) {
                stableFrames += 1
            } else {
                stableFrames = if (isGoodQuality) 1 else 0
            }
            previousQuad = detection.quad

            val progress = (stableFrames / 6f).coerceIn(0f, 1f)
            val trigger = autoCaptureEnabledProvider() && stableFrames >= 6
            if (trigger) {
                stableFrames = 0
            }

            onStateUpdated(
                LiveScanFrameState(
                    quad = detection.quad,
                    detected = detection.detected,
                    confidence = detection.confidence,
                    stabilityProgress = progress,
                    shouldAutoCapture = trigger,
                    quality = quality
                )
            )
        } finally {
            gray.release()
            image.close()
        }
    }

    private fun quadDelta(a: QuadPoints, b: QuadPoints): Float {
        val d1 = hypot((a.topLeft.x - b.topLeft.x).toDouble(), (a.topLeft.y - b.topLeft.y).toDouble())
        val d2 = hypot((a.topRight.x - b.topRight.x).toDouble(), (a.topRight.y - b.topRight.y).toDouble())
        val d3 = hypot((a.bottomRight.x - b.bottomRight.x).toDouble(), (a.bottomRight.y - b.bottomRight.y).toDouble())
        val d4 = hypot((a.bottomLeft.x - b.bottomLeft.x).toDouble(), (a.bottomLeft.y - b.bottomLeft.y).toDouble())
        return ((d1 + d2 + d3 + d4) / 4.0).toFloat()
    }
}
