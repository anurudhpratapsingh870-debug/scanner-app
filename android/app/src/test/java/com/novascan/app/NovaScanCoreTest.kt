package com.novascan.app

import com.novascan.app.billing.BillingEntitlementManager
import com.novascan.app.data.local.AppSettings
import com.novascan.app.domain.DocumentType
import com.novascan.app.domain.FeatureKey
import com.novascan.app.domain.SubscriptionTier
import com.novascan.app.export.NativeOfficeExporter
import com.novascan.app.finance.ExpenseTrackerEngine
import com.novascan.app.ocr.DiffLineType
import com.novascan.app.ocr.DocumentDiffEngine
import com.novascan.app.ocr.MlKitBarcodeEngine
import com.novascan.app.ocr.MlKitOcrEngine
import com.novascan.app.pdf.NativePdfEngine
import com.novascan.app.vision.OpenCvImageProcessor
import com.novascan.app.vision.RedactionAndFormEngine
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.opencv.core.Point

class NovaScanCoreTest {

    @Test
    fun orderCorners_returnsDeterministicClockwiseOrder() {
        val shuffled = arrayOf(
            Point(400.0, 600.0),
            Point(20.0, 10.0),
            Point(15.0, 590.0),
            Point(410.0, 20.0)
        )
        val ordered = OpenCvImageProcessor.orderCorners(shuffled)
        assertEquals(20.0, ordered[0].x, 0.01) // TL
        assertEquals(410.0, ordered[1].x, 0.01) // TR
        assertEquals(400.0, ordered[2].x, 0.01) // BR
        assertEquals(15.0, ordered[3].x, 0.01) // BL
    }

    @Test
    fun mlKitIntelligence_extractsEntitiesAndClassifiesInvoice() {
        val sample = """
            ACME CLOUD SERVICES
            Invoice #INV-2026-089
            Bill To: billing@acme.io
            Phone: +1 (415) 555-0192
            Date: 2026-03-14
            Amount Due: $1,450.00
        """.trimIndent()

        val type = MlKitOcrEngine.classifyDocument(sample)
        val entities = MlKitOcrEngine.extractEntities(sample)
        val filename = MlKitOcrEngine.suggestSmartFilename(sample, type)

        assertEquals(DocumentType.INVOICE, type)
        assertTrue(entities.emails.contains("billing@acme.io"))
        assertTrue(entities.amounts.contains("$1,450.00"))
        assertTrue(filename.startsWith("Invoice_2026_"))
        assertTrue(filename.endsWith(".pdf"))
    }

    @Test
    fun pdfPageRanges_parsesAndDeduplicatesCorrectly() {
        val parsed = NativePdfEngine.parsePageRanges("1, 3-5, 3, 99", totalPages = 5)
        assertEquals(listOf(0, 2, 3, 4), parsed)
    }

    @Test
    fun documentDiffEngine_detectsAddedRemovedAndEqualClauses() {
        val diff = DocumentDiffEngine.computeLineDiff(
            originalText = "Clause 1: Net 30\nClause 2: $5,000\nClause 3: Governing Law",
            revisedText = "Clause 1: Net 30\nClause 2: $6,500\nClause 3: Governing Law"
        )
        assertTrue(diff.any { it.type == DiffLineType.REMOVED && it.text.contains("$5,000") })
        assertTrue(diff.any { it.type == DiffLineType.ADDED && it.text.contains("$6,500") })
        assertEquals(2, diff.count { it.type == DiffLineType.EQUAL })
    }

    @Test
    fun entitlements_unlockAllOfflineToolsInFreeGrowthTierAndGateCloudQuota() {
        val freeAtLimit = AppSettings(
            subscriptionTier = SubscriptionTier.FREE,
            cloudOcrCallsThisMonth = BillingEntitlementManager.FREE_CLOUD_OCR_LIMIT
        )
        // Free Growth Tier unlocks all local pro tools
        assertTrue(BillingEntitlementManager.checkEntitlement(FeatureKey.SECURE_VAULT, freeAtLimit).allowed)
        assertTrue(BillingEntitlementManager.checkEntitlement(FeatureKey.PDF_MERGE_SPLIT, freeAtLimit).allowed)
        assertTrue(BillingEntitlementManager.checkEntitlement(FeatureKey.SEARCHABLE_PDF, freeAtLimit).allowed)
        // Cloud OCR quota caps at 50/mo on Free, unlimited/expanded on Pro
        assertFalse(BillingEntitlementManager.checkEntitlement(FeatureKey.CLOUD_OCR, freeAtLimit).allowed)

        val proSettings = AppSettings(subscriptionTier = SubscriptionTier.PRO_ANNUAL, cloudOcrCallsThisMonth = 999)
        assertTrue(BillingEntitlementManager.checkEntitlement(FeatureKey.CLOUD_OCR, proSettings).allowed)
    }

    @Test
    fun officeExporter_escapesXmlAndNeutralizesSpreadsheetFormulas() {
        assertEquals("A &amp; B &lt;tag&gt;", NativeOfficeExporter.escapeXml("A & B <tag>"))
        assertEquals("'=CMD()", NativeOfficeExporter.neutralizeFormula("=CMD()"))
        assertEquals("'+1+1", NativeOfficeExporter.neutralizeFormula("+1+1"))
        assertEquals("Safe Label", NativeOfficeExporter.neutralizeFormula("Safe Label"))
    }

    @Test
    fun redactionEngine_detectsAndScrubsPiiFromOcrText() {
        val sensitive = "SSN: 123-45-6789 | Email: ceo@novascan.io | Phone: (415) 555-0192"
        val matches = RedactionAndFormEngine.detectSensitiveMatches(sensitive)
        assertTrue(matches.contains("123-45-6789"))
        assertTrue(matches.contains("ceo@novascan.io"))

        val scrubbed = RedactionAndFormEngine.scrubPiiFromOcr(sensitive)
        assertFalse(scrubbed.contains("123-45-6789"))
        assertFalse(scrubbed.contains("ceo@novascan.io"))
        assertTrue(scrubbed.contains("[REDACTED]"))
    }

    @Test
    fun expenseTracker_parsesCurrencyAndCategorizesReceipts() {
        assertEquals(1450.75, ExpenseTrackerEngine.parseAmount("$1,450.75"), 0.001)
        assertEquals("Meals & Dining", ExpenseTrackerEngine.categorize("Blue Bottle Cafe", "Espresso & pastry"))
        assertEquals("Office & Software", ExpenseTrackerEngine.categorize("Acme Cloud", "SaaS hosting invoice"))
    }

    @Test
    fun barcodeParser_parsesSafeSchemesAndBlocksUnsafeSchemes() {
        val https = MlKitBarcodeEngine.parsePayload("https://novascan.app/doc/123")
        assertEquals("url", https.type)
        assertEquals("https://novascan.app/doc/123", https.safeUrl)

        val wifi = MlKitBarcodeEngine.parsePayload("WIFI:T:WPA;S:StudioNet;P:secret;;")
        assertEquals("wifi", wifi.type)
        assertTrue(wifi.title.contains("StudioNet"))

        val unsafe = MlKitBarcodeEngine.parsePayload("javascript:alert(1)")
        assertEquals("text", unsafe.type)
        assertNull(unsafe.safeUrl)
    }
}
