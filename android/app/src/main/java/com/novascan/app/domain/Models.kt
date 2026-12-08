package com.novascan.app.domain

import kotlinx.serialization.Serializable

enum class FilterPreset(val displayName: String, val subtitle: String) {
    ORIGINAL("Original", "Unmodified perspective-corrected scan"),
    AUTO_ENHANCE("Auto Enhance", "Shadow removal, balanced exposure & crisp text"),
    DOCUMENT("Document", "White background with legible dark typography"),
    BLACK_AND_WHITE("Black & White", "Adaptive monochrome for forms & receipts"),
    GRAYSCALE("Grayscale", "Clean tonal luminance for monochrome print"),
    COLOR("Color", "Vivid inks and highlighters on paper"),
    MAGIC_COLOR("Magic Color", "Background cleanup with boosted color clarity"),
    PHOTO("Photo", "Preserves smooth photographic tonal gradations"),
    HIGH_CONTRAST("High Contrast", "Deep ink separation for faint printouts"),
    NATURAL("Natural", "Gentle exposure balance with paper warmth"),
    CLEAN_BACKGROUND("Clean Background", "Aggressive shadow and background whitening")
}

@Serializable
data class ImageAdjustments(
    val brightness: Int = 0,     // -80..80
    val contrast: Int = 0,       // -80..80
    val saturation: Int = 0,     // -100..100
    val sharpness: Int = 20,     // 0..100
    val threshold: Int = 140     // 60..220
)

@Serializable
data class NormalizedPoint(val x: Float, val y: Float)

@Serializable
data class QuadPoints(
    val topLeft: NormalizedPoint = NormalizedPoint(0.05f, 0.05f),
    val topRight: NormalizedPoint = NormalizedPoint(0.95f, 0.05f),
    val bottomRight: NormalizedPoint = NormalizedPoint(0.95f, 0.95f),
    val bottomLeft: NormalizedPoint = NormalizedPoint(0.05f, 0.95f)
)

enum class ScanMode(val label: String) {
    DOCUMENT("Document"),
    MULTI_PAGE("Multi-Page"),
    ID_CARD("ID Card (2-Side)"),
    BOOK("Book Split"),
    QR_BARCODE("QR Code"),
    RECEIPT("Receipt"),
    WHITEBOARD("Whiteboard")
}

@Serializable
data class BatchDraftRecord(
    val filePaths: List<String> = emptyList(),
    val quads: List<QuadPoints> = emptyList(),
    val updatedAt: Long = System.currentTimeMillis()
)

enum class DocumentType(val label: String) {
    INVOICE("Invoice"),
    RECEIPT("Receipt"),
    CONTRACT("Contract"),
    NOTES("Notes"),
    FORM("Form"),
    ID_DOCUMENT("ID Document"),
    BUSINESS_CARD("Business Card"),
    CERTIFICATE("Certificate"),
    GENERAL("General")
}

enum class PdfPageSize(val widthPt: Int, val heightPt: Int) {
    AUTO(595, 842),
    A4(595, 842),
    A3(842, 1191),
    LETTER(612, 792),
    LEGAL(612, 1008)
}

enum class PdfQualityPreset(val jpegQuality: Int, val maxEdgePx: Int) {
    LOW(55, 1100),
    BALANCED(78, 1650),
    HIGH(90, 2400),
    ORIGINAL(96, 4096)
}

data class PdfExportOptions(
    val pageSize: PdfPageSize = PdfPageSize.A4,
    val quality: PdfQualityPreset = PdfQualityPreset.BALANCED,
    val searchableOcrLayer: Boolean = true,
    val includePageNumbers: Boolean = true,
    val headerText: String = "",
    val footerText: String = "",
    val watermarkText: String? = null,
    val watermarkOpacity: Float = 0.16f
)

enum class SubscriptionTier {
    FREE,
    PRO_MONTHLY,
    PRO_ANNUAL
}

enum class FeatureKey {
    UNLIMITED_PAGES,
    SEARCHABLE_PDF,
    HIGH_QUALITY_PDF,
    PDF_MERGE_SPLIT,
    CUSTOM_WATERMARK,
    CLOUD_OCR,
    AI_ASSISTANT,
    SECURE_VAULT,
    DOCUMENT_COMPARISON
}

data class CaptureQualityReport(
    val sharpScore: Double,
    val meanLuminance: Double,
    val glareFraction: Double,
    val isBlurry: Boolean,
    val isLowLight: Boolean,
    val hasGlare: Boolean,
    val guidance: String
)
