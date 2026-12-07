package com.novascan.app.finance

import com.novascan.app.data.local.DocumentWithPages
import com.novascan.app.export.NativeOfficeExporter
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.math.roundToInt

data class ExpenseItem(
    val documentId: String,
    val title: String,
    val merchant: String,
    val date: String,
    val monthKey: String,
    val category: String,
    val currency: String,
    val tax: Double,
    val total: Double
)

data class ExpenseSummaryReport(
    val items: List<ExpenseItem>,
    val totalSpend: Double,
    val totalTax: Double,
    val currency: String,
    val byCategory: Map<String, Double>
)

/**
 * Native Android Receipt Expense Tracker & Tax Ledger engine.
 * Auto-categorizes scanned receipts/invoices from Room and exports formula-safe CSV reports.
 */
@Singleton
class ExpenseTrackerEngine @Inject constructor() {

    fun buildReport(documents: List<DocumentWithPages>): ExpenseSummaryReport {
        val items = mutableListOf<ExpenseItem>()
        val amountRegex = Regex("(?:\\$|€|£|₹)\\s?\\d[\\d,]*(?:\\.\\d{2})?")
        val taxRegex = Regex("(?i)(?:tax|gst|vat)[^\\d]{0,12}(\\d[\\d,]*(?:\\.\\d{2})?)")
        val dateRegex = Regex("\\b(20\\d{2}[-/]\\d{1,2}[-/]\\d{1,2})\\b")

        documents.filter { !it.document.trashed }.forEach { doc ->
            val combined = doc.orderedPages.joinToString("\n") { it.ocrText }
            val amounts = amountRegex.findAll(combined).map { parseAmount(it.value) }.filter { it > 0 }.toList()
            val total = amounts.maxOrNull() ?: 0.0
            if (total <= 0.0 && doc.document.docType != "Receipt" && doc.document.docType != "Invoice") return@forEach
            if (total <= 0.0) return@forEach

            val tax = taxRegex.find(combined)?.groupValues?.getOrNull(1)?.let { parseAmount(it) } ?: 0.0
            val merchant = combined.lines().map { it.trim() }.firstOrNull { it.length > 2 }?.take(48)
                ?: doc.document.title.removeSuffix(".pdf")
            val dateStr = dateRegex.find(combined)?.value
                ?: SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date(doc.document.createdAt))
            val monthKey = dateStr.take(7).replace("/", "-")
            val currency = when {
                combined.contains("₹") -> "INR"
                combined.contains("€") -> "EUR"
                combined.contains("£") -> "GBP"
                else -> "USD"
            }

            items += ExpenseItem(
                documentId = doc.document.id,
                title = doc.document.title,
                merchant = merchant,
                date = dateStr,
                monthKey = monthKey,
                category = categorize(merchant, combined),
                currency = currency,
                tax = tax,
                total = total
            )
        }

        val totalSpend = round2(items.sumOf { it.total })
        val totalTax = round2(items.sumOf { it.tax })
        val byCat = items.groupBy { it.category }.mapValues { (_, list) -> round2(list.sumOf { it.total }) }

        return ExpenseSummaryReport(
            items = items.sortedByDescending { it.monthKey },
            totalSpend = totalSpend,
            totalTax = totalTax,
            currency = items.firstOrNull()?.currency ?: "USD",
            byCategory = byCat
        )
    }

    fun toCsv(report: ExpenseSummaryReport): String {
        val sb = StringBuilder()
        sb.appendLine("Date,Month,Merchant,Category,Document,Currency,Tax,Total")
        report.items.forEach { item ->
            sb.appendLine(
                listOf(
                    item.date,
                    item.monthKey,
                    item.merchant,
                    item.category,
                    item.title,
                    item.currency,
                    String.format(Locale.US, "%.2f", item.tax),
                    String.format(Locale.US, "%.2f", item.total)
                ).joinToString(",") { cell ->
                    val safe = NativeOfficeExporter.neutralizeFormula(cell).replace("\"", "\"\"")
                    "\"$safe\""
                }
            )
        }
        return sb.toString()
    }

    companion object {
        fun parseAmount(raw: String): Double =
            raw.replace(Regex("[^0-9.-]"), "").toDoubleOrNull()?.let { round2(it) } ?: 0.0

        fun round2(value: Double): Double = (value * 100.0).roundToInt() / 100.0

        fun categorize(merchant: String, text: String): String {
            val hay = "$merchant $text".lowercase(Locale.US)
            return when {
                Regex("coffee|cafe|restaurant|bistro|lunch|dinner|bakery|food").containsMatchIn(hay) -> "Meals & Dining"
                Regex("airline|flight|uber|lyft|taxi|hotel|parking|fuel|transit").containsMatchIn(hay) -> "Travel & Transit"
                Regex("cloud|saas|software|hosting|subscription|license").containsMatchIn(hay) -> "Office & Software"
                Regex("architecture|consulting|legal|accounting|audit|retainer").containsMatchIn(hay) -> "Professional Services"
                Regex("paper|printer|toner|hardware|supplies|equipment").containsMatchIn(hay) -> "Supplies & Equipment"
                Regex("electric|water|internet|broadband|telecom|utility").containsMatchIn(hay) -> "Utilities & Telecom"
                else -> "Other"
            }
        }
    }
}
