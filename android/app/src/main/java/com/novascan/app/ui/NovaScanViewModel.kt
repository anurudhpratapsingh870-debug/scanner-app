package com.novascan.app.ui

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.util.Base64
import androidx.core.content.FileProvider
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.android.billingclient.api.ProductDetails
import com.novascan.app.BuildConfig
import com.novascan.app.billing.BillingEntitlementManager
import com.novascan.app.data.local.AppSettings
import com.novascan.app.data.local.DocumentEntity
import com.novascan.app.data.local.DocumentWithPages
import com.novascan.app.data.local.PageEntity
import com.novascan.app.data.local.SettingsDataStore
import com.novascan.app.data.local.VaultEntity
import com.novascan.app.data.remote.CloudOcrRequest
import com.novascan.app.data.remote.ExtractTableRequest
import com.novascan.app.data.remote.NovaScanApiService
import com.novascan.app.data.remote.QaRequest
import com.novascan.app.data.remote.SummarizeRequest
import com.novascan.app.data.remote.TranslateRequest
import com.novascan.app.data.repository.DocumentRepository
import com.novascan.app.domain.FeatureKey
import com.novascan.app.domain.FilterPreset
import com.novascan.app.domain.ImageAdjustments
import com.novascan.app.domain.PdfExportOptions
import com.novascan.app.domain.QuadPoints
import com.novascan.app.domain.SubscriptionTier
import com.novascan.app.export.NativeOfficeExporter
import com.novascan.app.finance.ExpenseSummaryReport
import com.novascan.app.finance.ExpenseTrackerEngine
import com.novascan.app.ocr.MlKitBarcodeEngine
import com.novascan.app.ocr.ParsedBarcodeResult
import com.novascan.app.pdf.NativePdfEngine
import com.novascan.app.security.KeystoreVaultManager
import com.novascan.app.vision.FormFillStampSpec
import com.novascan.app.vision.IdAndBookLayoutEngine
import com.novascan.app.vision.NormalizedRedactionBox
import com.novascan.app.vision.OpenCvImageProcessor
import com.novascan.app.vision.RedactionAndFormEngine
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import java.io.File
import java.io.FileOutputStream
import javax.inject.Inject

@OptIn(ExperimentalCoroutinesApi::class)
@HiltViewModel
class NovaScanViewModel @Inject constructor(
    @ApplicationContext private val appContext: Context,
    private val repository: DocumentRepository,
    private val settingsDataStore: SettingsDataStore,
    private val imageProcessor: OpenCvImageProcessor,
    private val pdfEngine: NativePdfEngine,
    private val officeExporter: NativeOfficeExporter,
    private val idAndBookEngine: IdAndBookLayoutEngine,
    private val redactionEngine: RedactionAndFormEngine,
    private val expenseTracker: ExpenseTrackerEngine,
    private val barcodeEngine: MlKitBarcodeEngine,
    private val apiService: NovaScanApiService,
    private val vaultManager: KeystoreVaultManager,
    val billingManager: BillingEntitlementManager
) : ViewModel() {

    val documents: StateFlow<List<DocumentWithPages>> = repository.observeDocuments()
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyList())

    private val _searchQuery = MutableStateFlow("")
    val searchQuery: StateFlow<String> = _searchQuery.asStateFlow()

    val ftsFilteredDocuments: StateFlow<List<DocumentWithPages>> = _searchQuery
        .flatMapLatest { q ->
            if (q.isBlank()) repository.observeDocuments() else repository.searchDocumentsFts(q)
        }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyList())

    fun setSearchQuery(query: String) {
        _searchQuery.value = query
    }

    val vaultEntries: StateFlow<List<VaultEntity>> = repository.observeVaultEntries()
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyList())

    val settings: StateFlow<AppSettings> = settingsDataStore.settingsFlow
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), AppSettings())

    private val _busyMessage = MutableStateFlow<String?>(null)
    val busyMessage: StateFlow<String?> = _busyMessage.asStateFlow()

    private val _statusBanner = MutableStateFlow<String?>(null)
    val statusBanner: StateFlow<String?> = _statusBanner.asStateFlow()

    private val _aiResponseText = MutableStateFlow("")
    val aiResponseText: StateFlow<String> = _aiResponseText.asStateFlow()

    private val _vaultUnlocked = MutableStateFlow(false)
    val vaultUnlocked: StateFlow<Boolean> = _vaultUnlocked.asStateFlow()

    private val _decryptedVaultTexts = MutableStateFlow<Map<String, String>>(emptyMap())
    val decryptedVaultTexts: StateFlow<Map<String, String>> = _decryptedVaultTexts.asStateFlow()

    private val _savedSignature = MutableStateFlow<Bitmap?>(null)
    val savedSignature: StateFlow<Bitmap?> = _savedSignature.asStateFlow()

    private val _backendStatus = MutableStateFlow("Checking backend…")
    val backendStatus: StateFlow<String> = _backendStatus.asStateFlow()

    private val _lastBarcodeResult = MutableStateFlow<ParsedBarcodeResult?>(null)
    val lastBarcodeResult: StateFlow<ParsedBarcodeResult?> = _lastBarcodeResult.asStateFlow()

    init {
        billingManager.connectAndQuery()
        checkBackendHealth()
    }

    fun checkBackendHealth() {
        viewModelScope.launch {
            runCatching { apiService.checkHealth() }
                .onSuccess { h ->
                    _backendStatus.value = if (h.ok) {
                        "Connected (${h.model} · AI ${if (h.aiConfigured) "Ready" else "Unconfigured"})"
                    } else {
                        "Backend degraded"
                    }
                }
                .onFailure {
                    _backendStatus.value = "Offline (On-device OpenCV, ML Kit, PDF & Vault active)"
                }
        }
    }

    fun clearBanner() {
        _statusBanner.value = null
    }

    fun saveScannedBatch(
        capturedFiles: List<File>,
        quads: List<QuadPoints>,
        onCreated: (String) -> Unit
    ) {
        viewModelScope.launch {
            _busyMessage.value = "Enhancing ${capturedFiles.size} scanned page(s) with OpenCV & ML Kit…"
            runCatching {
                repository.createDocumentFromCaptures(
                    capturedFiles = capturedFiles,
                    quads = quads,
                    defaultFilter = settings.value.defaultFilter
                )
            }.onSuccess { docId ->
                _busyMessage.value = null
                _statusBanner.value = "Saved multi-page scan with on-device OCR"
                onCreated(docId)
            }.onFailure { err ->
                _busyMessage.value = null
                _statusBanner.value = "Scan processing failed: ${err.message}"
            }
        }
    }

    fun applyFilter(page: PageEntity, filter: FilterPreset) {
        viewModelScope.launch {
            _busyMessage.value = "Applying ${filter.displayName}…"
            runCatching { repository.reprocessPage(page = page, newFilter = filter) }
                .onFailure { _statusBanner.value = "Filter error: ${it.message}" }
            _busyMessage.value = null
        }
    }

    fun applyFilterToAll(docId: String, filter: FilterPreset) {
        viewModelScope.launch {
            _busyMessage.value = "Applying ${filter.displayName} to all pages…"
            runCatching { repository.applyFilterToAllPages(docId, filter) }
                .onSuccess { _statusBanner.value = "Applied ${filter.displayName} to every page" }
                .onFailure { _statusBanner.value = "Batch filter error: ${it.message}" }
            _busyMessage.value = null
        }
    }

    fun applyQuadCrop(page: PageEntity, quad: QuadPoints) {
        viewModelScope.launch {
            _busyMessage.value = "Warping perspective crop…"
            runCatching { repository.reprocessPage(page = page, newQuad = quad) }
                .onSuccess { _statusBanner.value = "Applied perspective crop" }
                .onFailure { _statusBanner.value = "Crop failed: ${it.message}" }
            _busyMessage.value = null
        }
    }

    fun saveCleanedPage(page: PageEntity, cleanedBitmap: Bitmap) {
        viewModelScope.launch {
            _busyMessage.value = "Saving Clean Up edits…"
            runCatching { repository.saveCleanedPageBitmap(page, cleanedBitmap) }
                .onSuccess { _statusBanner.value = "Saved blemish cleanup" }
                .onFailure { _statusBanner.value = "Cleanup save failed: ${it.message}" }
            _busyMessage.value = null
        }
    }

    fun applyAdjustments(page: PageEntity, adjustments: ImageAdjustments) {
        viewModelScope.launch {
            _busyMessage.value = "Updating image adjustments…"
            runCatching { repository.reprocessPage(page = page, newAdjustments = adjustments) }
            _busyMessage.value = null
        }
    }

    fun rotatePage(page: PageEntity) {
        viewModelScope.launch {
            val next = (page.rotationDegrees + 90) % 360
            repository.reprocessPage(page = page, newRotation = next)
        }
    }

    fun deletePage(docId: String, pageId: String) {
        viewModelScope.launch { repository.deletePage(docId, pageId) }
    }

    fun movePage(docId: String, fromIndex: Int, delta: Int) {
        viewModelScope.launch { repository.movePage(docId, fromIndex, delta) }
    }

    fun renameDocument(doc: DocumentEntity, newTitle: String) {
        viewModelScope.launch {
            repository.updateDocumentMeta(doc.copy(title = newTitle.trim().ifEmpty { doc.title }))
        }
    }

    fun toggleFavorite(doc: DocumentEntity) {
        viewModelScope.launch { repository.updateDocumentMeta(doc.copy(favorite = !doc.favorite)) }
    }

    fun toggleArchive(doc: DocumentEntity) {
        viewModelScope.launch { repository.updateDocumentMeta(doc.copy(archived = !doc.archived)) }
    }

    fun moveToTrash(doc: DocumentEntity) {
        viewModelScope.launch {
            repository.moveToTrash(doc)
            _statusBanner.value = "Moved ${doc.title} to Trash"
        }
    }

    fun restoreFromTrash(doc: DocumentEntity) {
        viewModelScope.launch {
            repository.restoreFromTrash(doc)
            _statusBanner.value = "Restored ${doc.title}"
        }
    }

    fun deletePermanently(docId: String) {
        viewModelScope.launch {
            repository.deleteDocumentPermanently(docId)
            _statusBanner.value = "Deleted permanently"
        }
    }

    fun saveReusableSignature(bitmap: Bitmap) {
        _savedSignature.value = bitmap
        _statusBanner.value = "Saved digital signature for PDF stamping"
    }

    fun unlockVaultBiometrically(activity: FragmentActivity) {
        vaultManager.promptBiometricUnlock(
            activity = activity,
            onSuccess = {
                viewModelScope.launch {
                    val map = mutableMapOf<String, String>()
                    vaultEntries.value.forEach { entry ->
                        runCatching { repository.decryptVaultEntry(entry) }
                            .onSuccess { plain -> map[entry.id] = plain }
                    }
                    _decryptedVaultTexts.value = map
                    _vaultUnlocked.value = true
                    _statusBanner.value = "Secure Vault decrypted in memory"
                }
            },
            onError = { msg ->
                _statusBanner.value = "Vault unlock canceled: $msg"
            }
        )
    }

    fun lockVault() {
        _vaultUnlocked.value = false
        _decryptedVaultTexts.value = emptyMap()
    }

    fun moveToVault(docId: String) {
        val decision = BillingEntitlementManager.checkEntitlement(FeatureKey.SECURE_VAULT, settings.value)
        if (!decision.allowed) {
            _statusBanner.value = decision.reason
            return
        }
        viewModelScope.launch {
            runCatching { repository.encryptDocumentIntoVault(docId) }
                .onSuccess { _statusBanner.value = "Encrypted into Android Keystore AES-256-GCM Vault" }
                .onFailure { _statusBanner.value = "Vault encryption failed: ${it.message}" }
        }
    }

    fun exportAndSharePdf(
        activity: Activity,
        doc: DocumentWithPages,
        options: PdfExportOptions,
        stampSignature: Boolean = false
    ) {
        viewModelScope.launch {
            _busyMessage.value = "Building full-resolution PDF…"
            runCatching {
                val exportDoc = if (options.quality.maxEdgePx > OpenCvImageProcessor.PROXY_MAX_DIMENSION) {
                    repository.promoteDocumentPagesToFullResolution(doc.document.id) ?: doc
                } else {
                    doc
                }
                val pdfFile = pdfEngine.exportDocumentToPdf(
                    docWithPages = exportDoc,
                    options = options,
                    signatureBitmap = if (stampSignature) _savedSignature.value else null
                )
                sharePdfFile(activity, pdfFile, exportDoc.document.title)
                pdfFile.name
            }.onSuccess { name ->
                _statusBanner.value = "Exported $name"
            }.onFailure { err ->
                _statusBanner.value = "PDF export failed: ${err.message}"
            }
            _busyMessage.value = null
        }
    }

    fun mergeAndSharePdfs(activity: Activity, docs: List<DocumentWithPages>) {
        val decision = BillingEntitlementManager.checkEntitlement(FeatureKey.PDF_MERGE_SPLIT, settings.value)
        if (!decision.allowed) {
            _statusBanner.value = decision.reason
            return
        }
        viewModelScope.launch {
            _busyMessage.value = "Merging ${docs.size} documents…"
            runCatching {
                val merged = pdfEngine.mergeDocumentsToPdf(docs)
                sharePdfFile(activity, merged, merged.name)
                merged.name
            }.onSuccess { name ->
                _statusBanner.value = "Merged PDF ready ($name)"
            }.onFailure { err ->
                _statusBanner.value = "Merge failed: ${err.message}"
            }
            _busyMessage.value = null
        }
    }

    fun splitAndSharePdf(activity: Activity, doc: DocumentWithPages, pageRanges: String) {
        val decision = BillingEntitlementManager.checkEntitlement(FeatureKey.PDF_MERGE_SPLIT, settings.value)
        if (!decision.allowed) {
            _statusBanner.value = decision.reason
            return
        }
        viewModelScope.launch {
            _busyMessage.value = "Splitting pages ($pageRanges)…"
            runCatching {
                val full = pdfEngine.exportDocumentToPdf(doc, PdfExportOptions())
                val split = pdfEngine.splitPdfByRanges(full, pageRanges, "${doc.document.title}_split")
                sharePdfFile(activity, split, split.name)
                split.name
            }.onSuccess { name ->
                _statusBanner.value = "Split PDF exported ($name)"
            }.onFailure { err ->
                _statusBanner.value = "Split failed: ${err.message}"
            }
            _busyMessage.value = null
        }
    }

    fun exportDocumentToImages(doc: DocumentWithPages) {
        viewModelScope.launch {
            _busyMessage.value = "Exporting JPEG pages…"
            runCatching { pdfEngine.exportDocumentPagesToImages(doc) }
                .onSuccess { files -> _statusBanner.value = "Exported ${files.size} image(s) to cache/exports" }
                .onFailure { err -> _statusBanner.value = "Image export failed: ${err.message}" }
            _busyMessage.value = null
        }
    }

    private fun shareFile(activity: Activity, file: File, mimeType: String, subject: String, chooserTitle: String) {
        val uri = FileProvider.getUriForFile(appContext, "${appContext.packageName}.fileprovider", file)
        val shareIntent = Intent(Intent.ACTION_SEND).apply {
            type = mimeType
            putExtra(Intent.EXTRA_STREAM, uri)
            putExtra(Intent.EXTRA_SUBJECT, subject)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        activity.startActivity(Intent.createChooser(shareIntent, chooserTitle))
    }

    private fun sharePdfFile(activity: Activity, pdfFile: File, subject: String) {
        shareFile(activity, pdfFile, "application/pdf", subject, "Share or Save PDF")
    }

    fun exportAndShareDocx(activity: Activity, doc: DocumentWithPages) {
        viewModelScope.launch {
            _busyMessage.value = "Building Microsoft Word (.docx)…"
            runCatching {
                val docxFile = officeExporter.exportToDocx(doc)
                shareFile(
                    activity,
                    docxFile,
                    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                    docxFile.name,
                    "Share Word Document"
                )
                docxFile.name
            }.onSuccess { name ->
                _statusBanner.value = "Exported Word document ($name)"
            }.onFailure { err ->
                _statusBanner.value = "Word export failed: ${err.message}"
            }
            _busyMessage.value = null
        }
    }

    fun exportAndShareXlsx(activity: Activity, doc: DocumentWithPages) {
        viewModelScope.launch {
            _busyMessage.value = "Building Microsoft Excel (.xlsx)…"
            runCatching {
                val lines = doc.orderedPages
                    .flatMap { it.ocrText.lines() }
                    .map { it.trim() }
                    .filter { it.isNotEmpty() }
                val rows = lines.mapIndexed { idx, line ->
                    val cols = line.split(Regex("\\s*\\|\\s*|\\t|\\s{2,}")).filter { it.isNotBlank() }
                    if (cols.size >= 2) listOf("${idx + 1}") + cols else listOf("${idx + 1}", line)
                }
                val maxCols = (rows.maxOfOrNull { it.size } ?: 2).coerceAtLeast(2)
                val headers = (1..maxCols).map { if (it == 1) "Row" else "Column ${it - 1}" }
                val normalizedRows = rows.map { r -> r + List(maxCols - r.size) { "" } }
                val xlsxFile = officeExporter.exportRowsToXlsx(
                    fileNamePrefix = doc.document.title.removeSuffix(".pdf"),
                    sheetName = "Extracted Data",
                    headers = headers,
                    rows = normalizedRows
                )
                shareFile(
                    activity,
                    xlsxFile,
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    xlsxFile.name,
                    "Share Excel Workbook"
                )
                xlsxFile.name
            }.onSuccess { name ->
                _statusBanner.value = "Exported Excel workbook ($name)"
            }.onFailure { err ->
                _statusBanner.value = "Excel export failed: ${err.message}"
            }
            _busyMessage.value = null
        }
    }

    fun buildExpenseSummary(docs: List<DocumentWithPages> = documents.value): ExpenseSummaryReport =
        expenseTracker.buildReport(docs)

    fun exportExpenseReportCsv(activity: Activity) {
        viewModelScope.launch {
            _busyMessage.value = "Generating Receipt Expense Tax CSV…"
            runCatching {
                val report = expenseTracker.buildReport(documents.value)
                val csv = expenseTracker.toCsv(report)
                val exportDir = File(appContext.cacheDir, "exports").apply { mkdirs() }
                val csvFile = File(exportDir, "NovaScan_Expenses_Report.csv")
                csvFile.writeText(csv, Charsets.UTF_8)
                shareFile(activity, csvFile, "text/csv", csvFile.name, "Share Expense Tax CSV")
                csvFile.name
            }.onSuccess { name ->
                _statusBanner.value = "Exported Expense CSV ($name)"
            }.onFailure { err ->
                _statusBanner.value = "Expense CSV export failed: ${err.message}"
            }
            _busyMessage.value = null
        }
    }

    fun exportExpenseReportXlsx(activity: Activity) {
        viewModelScope.launch {
            _busyMessage.value = "Generating Receipt Expense Excel (.xlsx)…"
            runCatching {
                val report = expenseTracker.buildReport(documents.value)
                val headers = listOf("Date", "Month", "Merchant", "Category", "Document", "Currency", "Tax", "Total")
                val rows = report.items.map { item ->
                    listOf(
                        item.date,
                        item.monthKey,
                        item.merchant,
                        item.category,
                        item.title,
                        item.currency,
                        String.format(java.util.Locale.US, "%.2f", item.tax),
                        String.format(java.util.Locale.US, "%.2f", item.total)
                    )
                }
                val xlsxFile = officeExporter.exportRowsToXlsx(
                    fileNamePrefix = "NovaScan_Expenses_Ledger",
                    sheetName = "Expenses",
                    headers = headers,
                    rows = rows
                )
                shareFile(
                    activity,
                    xlsxFile,
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    xlsxFile.name,
                    "Share Expense Excel Workbook"
                )
                xlsxFile.name
            }.onSuccess { name ->
                _statusBanner.value = "Exported Expense Excel ($name)"
            }.onFailure { err ->
                _statusBanner.value = "Expense Excel export failed: ${err.message}"
            }
            _busyMessage.value = null
        }
    }

    fun burnRedactionsAndSave(
        page: PageEntity,
        sourceBitmap: Bitmap,
        redactions: List<NormalizedRedactionBox>,
        stamps: List<FormFillStampSpec>,
        scrubOcrPii: Boolean = true
    ) {
        viewModelScope.launch {
            _busyMessage.value = "Permanently burning PII redactions & form stamps…"
            runCatching {
                val burned = redactionEngine.burnRedactionsAndStamps(sourceBitmap, redactions, stamps)
                val updatedOcr = if (scrubOcrPii) {
                    RedactionAndFormEngine.scrubPiiFromOcr(page.ocrText)
                } else {
                    page.ocrText
                }
                repository.saveRedactedPageBitmap(page, burned, updatedOcr)
                burned.recycle()
            }.onSuccess {
                _statusBanner.value = "Permanently redacted pixels & scrubbed OCR text"
            }.onFailure { err ->
                _statusBanner.value = "Redaction failed: ${err.message}"
            }
            _busyMessage.value = null
        }
    }

    fun composeIdSheetAndSave(front: Bitmap, back: Bitmap, onCreated: (String) -> Unit = {}) {
        viewModelScope.launch {
            _busyMessage.value = "Composing Two-Side A4 ID Sheet…"
            runCatching {
                val composed = idAndBookEngine.composeTwoSideIdSheet(front, back)
                val temp = File(appContext.cacheDir, "id_sheet_${System.currentTimeMillis()}.jpg")
                FileOutputStream(temp).use { composed.compress(Bitmap.CompressFormat.JPEG, 94, it) }
                composed.recycle()
                val docId = repository.createDocumentFromCaptures(
                    capturedFiles = listOf(temp),
                    quads = listOf(QuadPoints()),
                    defaultFilter = FilterPreset.ORIGINAL
                )
                temp.delete()
                docId
            }.onSuccess { docId ->
                _statusBanner.value = "Saved Two-Side A4 ID Card Sheet"
                onCreated(docId)
            }.onFailure { err ->
                _statusBanner.value = "ID Card layout failed: ${err.message}"
            }
            _busyMessage.value = null
        }
    }

    fun splitBookAndSave(spread: Bitmap, splitRatio: Float = 0.5f, onCreated: (String) -> Unit = {}) {
        viewModelScope.launch {
            _busyMessage.value = "Splitting 2-page book spread…"
            runCatching {
                val (leftBmp, rightBmp) = idAndBookEngine.splitBookSpread(spread, splitRatio)
                val leftFile = File(appContext.cacheDir, "book_l_${System.currentTimeMillis()}.jpg")
                val rightFile = File(appContext.cacheDir, "book_r_${System.currentTimeMillis()}.jpg")
                FileOutputStream(leftFile).use { leftBmp.compress(Bitmap.CompressFormat.JPEG, 93, it) }
                FileOutputStream(rightFile).use { rightBmp.compress(Bitmap.CompressFormat.JPEG, 93, it) }
                leftBmp.recycle()
                rightBmp.recycle()
                val docId = repository.createDocumentFromCaptures(
                    capturedFiles = listOf(leftFile, rightFile),
                    quads = listOf(QuadPoints(), QuadPoints()),
                    defaultFilter = settings.value.defaultFilter
                )
                leftFile.delete()
                rightFile.delete()
                docId
            }.onSuccess { docId ->
                _statusBanner.value = "Split book spread into 2 pages"
                onCreated(docId)
            }.onFailure { err ->
                _statusBanner.value = "Book split failed: ${err.message}"
            }
            _busyMessage.value = null
        }
    }

    fun scanQrFromBitmap(bitmap: Bitmap) {
        viewModelScope.launch {
            runCatching { barcodeEngine.scanBitmap(bitmap) }
                .onSuccess { results ->
                    val first = results.firstOrNull()
                    _lastBarcodeResult.value = first
                    if (first != null) {
                        _statusBanner.value = "QR/Barcode: ${first.title}"
                    }
                }
                .onFailure { err ->
                    _statusBanner.value = "Barcode scan failed: ${err.message}"
                }
        }
    }

    fun runCloudAiAction(doc: DocumentWithPages, action: String, promptOrLang: String) {
        val currentSettings = settings.value
        if (currentSettings.offlineOnlyMode) {
            _statusBanner.value = "Offline-Only Mode is enabled. Disable it in Profile to use Cloud AI."
            return
        }
        if (!currentSettings.cloudAiConsentGranted) {
            _statusBanner.value = "Grant explicit Cloud AI consent before uploading document text."
            return
        }
        val decision = BillingEntitlementManager.checkEntitlement(FeatureKey.AI_ASSISTANT, currentSettings)
        if (!decision.allowed) {
            _statusBanner.value = decision.reason
            return
        }

        val combinedText = doc.orderedPages.joinToString("\n\n") { it.ocrText }.trim()
        viewModelScope.launch {
            _busyMessage.value = "Running Cloud AI ($action)…"
            runCatching {
                when (action) {
                    "summarize" -> {
                        val res = apiService.summarize(SummarizeRequest(combinedText, doc.document.title))
                        buildString {
                            appendLine(res.summary)
                            if (res.keyPoints.isNotEmpty()) {
                                appendLine("\nKey Points:")
                                res.keyPoints.forEach { appendLine("• $it") }
                            }
                            if (res.actionItems.isNotEmpty()) {
                                appendLine("\nAction Items:")
                                res.actionItems.forEach { appendLine("• $it") }
                            }
                        }
                    }
                    "translate" -> {
                        val res = apiService.translate(TranslateRequest(combinedText, promptOrLang))
                        "Detected ${res.detectedSourceLanguage}:\n\n${res.translatedText}"
                    }
                    "tables" -> {
                        val res = apiService.extractTables(ExtractTableRequest(text = combinedText))
                        if (res.tables.isEmpty()) {
                            "No structured tables found in ${doc.document.title}."
                        } else {
                            res.tables.joinToString("\n\n") { tbl ->
                                buildString {
                                    appendLine(tbl.title.ifBlank { "Extracted Table" })
                                    appendLine(tbl.headers.joinToString(" | "))
                                    tbl.rows.forEach { row -> appendLine(row.joinToString(" | ")) }
                                }
                            }
                        }
                    }
                    "ocr" -> {
                        val pagePath = doc.orderedPages.firstOrNull()?.processedImagePath
                            ?: error("No page image available")
                        val bytes = imageProcessor.downscaleForCloudUpload(File(pagePath), maxDim = 1600, jpegQuality = 84)
                        val b64 = "data:image/jpeg;base64," + Base64.encodeToString(bytes, Base64.NO_WRAP)
                        val res = apiService.runCloudOcr(CloudOcrRequest(b64))
                        settingsDataStore.incrementCloudOcrCalls()
                        "Type: ${res.docType} · Suggested: ${res.suggestedFilename}\n\n${res.extractedText}"
                    }
                    else -> {
                        val res = apiService.askDocument(
                            QaRequest(
                                question = promptOrLang,
                                documentTitle = doc.document.title,
                                documentText = combinedText
                            )
                        )
                        buildString {
                            appendLine(res.answer)
                            if (res.citations.isNotEmpty()) {
                                appendLine("\nCitations:")
                                res.citations.forEach { appendLine("“$it”") }
                            }
                        }
                    }
                }
            }.onSuccess { text ->
                settingsDataStore.incrementAiQueries()
                _aiResponseText.value = text
            }.onFailure { err ->
                _statusBanner.value = "Cloud AI unavailable: ${err.message}"
            }
            _busyMessage.value = null
        }
    }

    fun setDarkMode(enabled: Boolean) = viewModelScope.launch { settingsDataStore.setDarkMode(enabled) }
    fun setOfflineOnly(enabled: Boolean) = viewModelScope.launch { settingsDataStore.setOfflineOnly(enabled) }
    fun setCloudConsent(granted: Boolean) = viewModelScope.launch { settingsDataStore.setCloudAiConsent(granted) }
    fun setAutoCapture(enabled: Boolean) = viewModelScope.launch { settingsDataStore.setAutoCapture(enabled) }
    fun setSubscriptionTierForTesting(tier: SubscriptionTier) {
        if (!BuildConfig.DEBUG) return
        viewModelScope.launch { settingsDataStore.setSubscriptionTier(tier) }
    }

    fun clearAllLocalData() {
        viewModelScope.launch {
            documents.value.forEach { repository.deleteDocumentPermanently(it.document.id) }
            lockVault()
            _statusBanner.value = "All local documents deleted from device"
        }
    }

    fun launchPlayBillingPurchase(activity: Activity, product: ProductDetails) {
        billingManager.launchSubscriptionFlow(activity, product)
    }
}
