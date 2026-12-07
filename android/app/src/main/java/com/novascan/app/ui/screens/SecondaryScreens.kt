package com.novascan.app.ui.screens

import android.app.Activity
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas as AndroidCanvas
import android.graphics.Color as AndroidColor
import android.graphics.Paint as AndroidPaint
import android.net.Uri
import com.novascan.app.BuildConfig
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.Fingerprint
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.PictureAsPdf
import androidx.compose.material.icons.rounded.RestoreFromTrash
import androidx.compose.material.icons.rounded.Star
import androidx.compose.material.icons.rounded.StarBorder
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.novascan.app.data.local.AppSettings
import com.novascan.app.data.local.DocumentWithPages
import com.novascan.app.domain.PdfExportOptions
import com.novascan.app.domain.PdfQualityPreset
import com.novascan.app.domain.SubscriptionTier
import com.novascan.app.ocr.DiffLineType
import com.novascan.app.ocr.DocumentDiffEngine
import com.novascan.app.ui.NovaScanViewModel
import com.novascan.app.ui.theme.EmberCore
import com.novascan.app.ui.theme.ObsidianInk

private enum class LibraryTab(val label: String) {
    ALL("All"),
    STARRED("Starred"),
    ARCHIVE("Archive"),
    TRASH("Trash"),
    VAULT("Vault")
}

@Composable
fun DocumentsLibraryScreen(
    activity: FragmentActivity,
    documents: List<DocumentWithPages>,
    vaultCount: Int,
    viewModel: NovaScanViewModel,
    onOpenDocument: (String) -> Unit
) {
    var scope by remember { mutableStateOf(LibraryTab.ALL) }
    var query by remember { mutableStateOf("") }
    val vaultUnlocked by viewModel.vaultUnlocked.collectAsStateWithLifecycle()
    val decryptedTexts by viewModel.decryptedVaultTexts.collectAsStateWithLifecycle()

    val filtered = documents.filter { item ->
        val d = item.document
        val matchesScope = when (scope) {
            LibraryTab.ALL -> !d.trashed && !d.archived
            LibraryTab.STARRED -> !d.trashed && !d.archived && d.favorite
            LibraryTab.ARCHIVE -> !d.trashed && d.archived
            LibraryTab.TRASH -> d.trashed
            LibraryTab.VAULT -> false
        }
        val matchesQuery = query.isBlank() ||
            d.title.contains(query, ignoreCase = true) ||
            d.folder.contains(query, ignoreCase = true) ||
            item.pages.any { it.ocrText.contains(query, ignoreCase = true) }
        matchesScope && matchesQuery
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 18.dp, end = 18.dp, top = 16.dp, bottom = 100.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        item {
            Text("Documents & Secure Vault", style = MaterialTheme.typography.headlineMedium)
        }
        item {
            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                items(LibraryTab.entries) { tab ->
                    val active = scope == tab
                    Surface(
                        onClick = { scope = tab },
                        shape = RoundedCornerShape(999.dp),
                        color = if (active) ObsidianInk else MaterialTheme.colorScheme.surface
                    ) {
                        val badge = if (tab == LibraryTab.VAULT) " ($vaultCount)" else ""
                        Text(
                            text = "${tab.label}$badge",
                            color = if (active) Color.White else MaterialTheme.colorScheme.onSurface,
                            fontSize = 12.sp,
                            modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp)
                        )
                    }
                }
            }
        }

        if (scope == LibraryTab.VAULT) {
            item {
                Surface(shape = RoundedCornerShape(24.dp), color = MaterialTheme.colorScheme.surface) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(18.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        Text("Android Keystore AES-256-GCM Vault", style = MaterialTheme.typography.titleMedium)
                        Text(
                            text = "Protected by hardware-backed cryptographic keys and BiometricPrompt.",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            if (!vaultUnlocked) {
                                Button(
                                    onClick = { viewModel.unlockVaultBiometrically(activity) },
                                    shape = RoundedCornerShape(999.dp),
                                    colors = ButtonDefaults.buttonColors(containerColor = EmberCore, contentColor = Color.White)
                                ) {
                                    Icon(Icons.Rounded.Fingerprint, contentDescription = null)
                                    Text(" Unlock with Biometrics")
                                }
                            } else {
                                Button(
                                    onClick = { viewModel.lockVault() },
                                    shape = RoundedCornerShape(999.dp),
                                    colors = ButtonDefaults.buttonColors(containerColor = ObsidianInk, contentColor = Color.White)
                                ) { Text("Lock Vault") }
                            }
                        }

                        if (vaultUnlocked) {
                            if (decryptedTexts.isEmpty()) {
                                Text("Vault is unlocked and empty.", style = MaterialTheme.typography.bodyMedium)
                            } else {
                                decryptedTexts.forEach { (id, plainText) ->
                                    Surface(
                                        shape = RoundedCornerShape(16.dp),
                                        color = MaterialTheme.colorScheme.surfaceVariant
                                    ) {
                                        Column(modifier = Modifier.padding(12.dp)) {
                                            Text("Decrypted Entry ($id)", fontWeight = FontWeight.SemiBold, fontSize = 12.sp)
                                            Text(plainText.take(260), fontSize = 12.sp)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        } else {
            item {
                OutlinedTextField(
                    value = query,
                    onValueChange = { query = it },
                    placeholder = { Text("Search filenames, folders, or OCR text…") },
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(18.dp),
                    singleLine = true
                )
            }
            items(filtered, key = { it.document.id }) { item ->
                Surface(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { onOpenDocument(item.document.id) },
                    shape = RoundedCornerShape(22.dp),
                    color = MaterialTheme.colorScheme.surface
                ) {
                    Row(
                        modifier = Modifier.padding(16.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(item.document.title, style = MaterialTheme.typography.titleMedium)
                            Text(
                                "${item.document.docType} · ${item.pages.size}p · ${item.document.folder}",
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                        if (scope == LibraryTab.TRASH) {
                            Row {
                                IconButton(onClick = { viewModel.restoreFromTrash(item.document) }) {
                                    Icon(Icons.Rounded.RestoreFromTrash, contentDescription = "Restore")
                                }
                                IconButton(onClick = { viewModel.deletePermanently(item.document.id) }) {
                                    Icon(Icons.Rounded.Delete, contentDescription = "Delete forever")
                                }
                            }
                        } else {
                            Row {
                                IconButton(onClick = { viewModel.toggleFavorite(item.document) }) {
                                    Icon(
                                        if (item.document.favorite) Icons.Rounded.Star else Icons.Rounded.StarBorder,
                                        contentDescription = "Favorite",
                                        tint = if (item.document.favorite) EmberCore else MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                }
                                IconButton(onClick = { viewModel.moveToVault(item.document.id) }) {
                                    Icon(Icons.Rounded.Lock, contentDescription = "Move to Keystore Vault")
                                }
                                IconButton(onClick = { viewModel.moveToTrash(item.document) }) {
                                    Icon(Icons.Rounded.Delete, contentDescription = "Move to Trash")
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun PdfToolsScreen(
    activity: Activity,
    documents: List<DocumentWithPages>,
    viewModel: NovaScanViewModel
) {
    var splitRange by remember { mutableStateOf("1") }
    val sigStrokes = remember { mutableStateListOf<List<Offset>>() }
    var currentStroke by remember { mutableStateOf<List<Offset>>(emptyList()) }

    val diffLines = remember(documents) {
        if (documents.size >= 2) {
            val textA = documents[0].orderedPages.joinToString("\n") { it.ocrText }
            val textB = documents[1].orderedPages.joinToString("\n") { it.ocrText }
            DocumentDiffEngine.computeLineDiff(textA, textB)
        } else {
            emptyList()
        }
    }

    val expenseReport = remember(documents) { viewModel.buildExpenseSummary(documents) }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 18.dp, end = 18.dp, top = 16.dp, bottom = 100.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        item {
            Text("PDF, Office & Expense Studio", style = MaterialTheme.typography.headlineMedium)
            Text(
                "All pro tools unlocked free: Receipt Expense Tracker, Word (.docx), Excel (.xlsx), Merge, Split, Redact & Signatures.",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }

        // Receipt Expense Tracker & Monthly Tax Ledger Card
        item {
            Surface(shape = RoundedCornerShape(24.dp), color = MaterialTheme.colorScheme.surface) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("Receipt Expense Tracker & Tax Ledger", style = MaterialTheme.typography.titleMedium)
                    Text(
                        text = "${expenseReport.items.size} receipts · Total ${expenseReport.currency} ${"%.2f".format(expenseReport.totalSpend)} · Tax ${expenseReport.currency} ${"%.2f".format(expenseReport.totalTax)}",
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.SemiBold,
                        color = EmberCore
                    )
                    if (expenseReport.byCategory.isNotEmpty()) {
                        expenseReport.byCategory.entries.take(4).forEach { (cat, sum) ->
                            Text(
                                text = "• $cat: ${expenseReport.currency} ${"%.2f".format(sum)}",
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(
                            onClick = { viewModel.exportExpenseReportCsv(activity) },
                            shape = RoundedCornerShape(999.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = ObsidianInk, contentColor = Color.White)
                        ) { Text("Export CSV") }
                        Button(
                            onClick = { viewModel.exportExpenseReportXlsx(activity) },
                            shape = RoundedCornerShape(999.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = EmberCore, contentColor = Color.White)
                        ) { Text("Export Excel (.xlsx)") }
                    }
                }
            }
        }

        // Batch Merge All Active Documents
        if (documents.size >= 2) {
            item {
                Surface(shape = RoundedCornerShape(24.dp), color = MaterialTheme.colorScheme.surface) {
                    Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text("Merge & Compare Documents", style = MaterialTheme.typography.titleMedium)
                        Button(
                            onClick = { viewModel.mergeAndSharePdfs(activity, documents.take(4)) },
                            shape = RoundedCornerShape(999.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = ObsidianInk, contentColor = Color.White)
                        ) { Text("Merge Top ${minOf(4, documents.size)} Documents into One PDF") }

                        if (diffLines.isNotEmpty()) {
                            Text(
                                "Clause Diff (${documents[0].document.title} vs ${documents[1].document.title})",
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                            diffLines.take(8).forEach { line ->
                                val prefix = when (line.type) {
                                    DiffLineType.ADDED -> "+ "
                                    DiffLineType.REMOVED -> "- "
                                    DiffLineType.EQUAL -> "  "
                                }
                                val tint = when (line.type) {
                                    DiffLineType.ADDED -> Color(0xFF0F766E)
                                    DiffLineType.REMOVED -> Color(0xFFB91C1C)
                                    DiffLineType.EQUAL -> MaterialTheme.colorScheme.onSurfaceVariant
                                }
                                Text("$prefix${line.text}", color = tint, fontSize = 11.sp, maxLines = 1)
                            }
                        }
                    }
                }
            }
        }

        // Reusable Digital Signature Creator Canvas
        item {
            Surface(shape = RoundedCornerShape(24.dp), color = MaterialTheme.colorScheme.surface) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("Digital Signature Creator", style = MaterialTheme.typography.titleMedium)
                    Canvas(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(140.dp)
                            .background(Color.White, RoundedCornerShape(16.dp))
                            .pointerInput(Unit) {
                                detectDragGestures(
                                    onDragStart = { start -> currentStroke = listOf(start) },
                                    onDragEnd = {
                                        if (currentStroke.isNotEmpty()) sigStrokes.add(currentStroke)
                                        currentStroke = emptyList()
                                    },
                                    onDrag = { change, _ ->
                                        change.consume()
                                        currentStroke = currentStroke + change.position
                                    }
                                )
                            }
                    ) {
                        (sigStrokes + listOf(currentStroke)).forEach { pts ->
                            if (pts.size > 1) {
                                val path = Path().apply {
                                    moveTo(pts.first().x, pts.first().y)
                                    pts.drop(1).forEach { lineTo(it.x, it.y) }
                                }
                                drawPath(path, color = ObsidianInk, style = Stroke(width = 6f, cap = StrokeCap.Round))
                            }
                        }
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(
                            onClick = {
                                val bmp = Bitmap.createBitmap(640, 220, Bitmap.Config.ARGB_8888)
                                val canvas = AndroidCanvas(bmp)
                                val paint = AndroidPaint(AndroidPaint.ANTI_ALIAS_FLAG).apply {
                                    color = AndroidColor.BLACK
                                    strokeWidth = 8f
                                    style = AndroidPaint.Style.STROKE
                                    strokeCap = AndroidPaint.Cap.ROUND
                                }
                                sigStrokes.forEach { pts ->
                                    for (i in 1 until pts.size) {
                                        canvas.drawLine(pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y, paint)
                                    }
                                }
                                viewModel.saveReusableSignature(bmp)
                            },
                            shape = RoundedCornerShape(999.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = EmberCore, contentColor = Color.White)
                        ) { Text("Save Signature") }

                        Button(
                            onClick = { sigStrokes.clear() },
                            shape = RoundedCornerShape(999.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = ObsidianInk, contentColor = Color.White)
                        ) { Text("Clear") }
                    }
                }
            }
        }

        // Per-Document Split, Compress, Searchable PDF & Image Export
        items(documents, key = { it.document.id }) { item ->
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(24.dp),
                color = MaterialTheme.colorScheme.surface
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(item.document.title, style = MaterialTheme.typography.titleMedium)
                    OutlinedTextField(
                        value = splitRange,
                        onValueChange = { splitRange = it },
                        label = { Text("Split page ranges (e.g. 1-2, 4)") },
                        modifier = Modifier.fillMaxWidth(),
                        singleLine = true,
                        shape = RoundedCornerShape(14.dp)
                    )
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        item {
                            Button(
                                onClick = {
                                    viewModel.exportAndSharePdf(
                                        activity,
                                        item,
                                        PdfExportOptions(quality = PdfQualityPreset.HIGH, searchableOcrLayer = true),
                                        stampSignature = true
                                    )
                                },
                                shape = RoundedCornerShape(999.dp),
                                colors = ButtonDefaults.buttonColors(containerColor = ObsidianInk, contentColor = Color.White)
                            ) {
                                Icon(Icons.Rounded.PictureAsPdf, contentDescription = null)
                                Text(" Searchable PDF")
                            }
                        }
                        item {
                            Button(
                                onClick = { viewModel.splitAndSharePdf(activity, item, splitRange) },
                                shape = RoundedCornerShape(999.dp),
                                colors = ButtonDefaults.buttonColors(containerColor = EmberCore, contentColor = Color.White)
                            ) { Text("Split Pages") }
                        }
                        item {
                            Button(
                                onClick = {
                                    viewModel.exportAndSharePdf(
                                        activity,
                                        item,
                                        PdfExportOptions(quality = PdfQualityPreset.LOW, watermarkText = "CONFIDENTIAL")
                                    )
                                },
                                shape = RoundedCornerShape(999.dp),
                                colors = ButtonDefaults.buttonColors(containerColor = ObsidianInk, contentColor = Color.White)
                            ) { Text("Compress + Watermark") }
                        }
                        item {
                            Button(
                                onClick = { viewModel.exportAndShareDocx(activity, item) },
                                shape = RoundedCornerShape(999.dp),
                                colors = ButtonDefaults.buttonColors(containerColor = EmberCore, contentColor = Color.White)
                            ) { Text("Word (.docx)") }
                        }
                        item {
                            Button(
                                onClick = { viewModel.exportAndShareXlsx(activity, item) },
                                shape = RoundedCornerShape(999.dp),
                                colors = ButtonDefaults.buttonColors(containerColor = ObsidianInk, contentColor = Color.White)
                            ) { Text("Excel (.xlsx)") }
                        }
                        item {
                            Button(
                                onClick = { viewModel.exportDocumentToImages(item) },
                                shape = RoundedCornerShape(999.dp),
                                colors = ButtonDefaults.buttonColors(containerColor = ObsidianInk, contentColor = Color.White)
                            ) { Text("Export JPGs") }
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun AiAssistantScreen(
    documents: List<DocumentWithPages>,
    settings: AppSettings,
    viewModel: NovaScanViewModel
) {
    val aiOutput by viewModel.aiResponseText.collectAsStateWithLifecycle()
    var question by remember { mutableStateOf("") }
    val activeDoc = documents.firstOrNull()

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 18.dp, end = 18.dp, top = 16.dp, bottom = 100.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        item {
            Text("Optional Cloud AI Assistant", style = MaterialTheme.typography.headlineMedium)
            Text(
                "Documents stay 100% on-device until you grant explicit Cloud AI consent and tap an action below.",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
        item {
            Surface(shape = RoundedCornerShape(22.dp), color = MaterialTheme.colorScheme.surface) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(16.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("Explicit Cloud AI Consent", style = MaterialTheme.typography.titleMedium)
                        Text(
                            "Allow sending selected document text to NOVA SCAN backend.",
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                    Switch(
                        checked = settings.cloudAiConsentGranted,
                        onCheckedChange = { viewModel.setCloudConsent(it) }
                    )
                }
            }
        }

        if (activeDoc != null) {
            item {
                OutlinedTextField(
                    value = question,
                    onValueChange = { question = it },
                    placeholder = { Text("Ask a question about ${activeDoc.document.title}…") },
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(18.dp)
                )
            }
            item {
                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    item {
                        Button(
                            onClick = { viewModel.runCloudAiAction(activeDoc, "qa", question.ifBlank { "Summarize key obligations and totals." }) },
                            shape = RoundedCornerShape(999.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = ObsidianInk, contentColor = Color.White)
                        ) { Text("Ask") }
                    }
                    item {
                        Button(
                            onClick = { viewModel.runCloudAiAction(activeDoc, "summarize", "") },
                            shape = RoundedCornerShape(999.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = EmberCore, contentColor = Color.White)
                        ) { Text("Summarize") }
                    }
                    item {
                        Button(
                            onClick = { viewModel.runCloudAiAction(activeDoc, "translate", "Spanish") },
                            shape = RoundedCornerShape(999.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = ObsidianInk, contentColor = Color.White)
                        ) { Text("Translate ES") }
                    }
                    item {
                        Button(
                            onClick = { viewModel.runCloudAiAction(activeDoc, "tables", "") },
                            shape = RoundedCornerShape(999.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = ObsidianInk, contentColor = Color.White)
                        ) { Text("Extract Tables") }
                    }
                }
            }
        }

        if (aiOutput.isNotBlank()) {
            item {
                Surface(shape = RoundedCornerShape(24.dp), color = MaterialTheme.colorScheme.surface) {
                    Text(
                        text = aiOutput,
                        style = MaterialTheme.typography.bodyMedium,
                        modifier = Modifier.padding(18.dp)
                    )
                }
            }
        }
    }
}

@Composable
fun ProfileSettingsScreen(
    activity: Activity,
    settings: AppSettings,
    viewModel: NovaScanViewModel
) {
    val products by viewModel.billingManager.availableProducts.collectAsStateWithLifecycle()
    val backendStatus by viewModel.backendStatus.collectAsStateWithLifecycle()

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 18.dp, end = 18.dp, top = 16.dp, bottom = 100.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        item {
            Text("Settings, Backend & Plan", style = MaterialTheme.typography.headlineMedium)
        }
        item {
            Surface(shape = RoundedCornerShape(24.dp), color = MaterialTheme.colorScheme.surface) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    SettingRow("Dark Appearance", settings.darkMode) { viewModel.setDarkMode(it) }
                    SettingRow("Offline-Only Privacy Mode", settings.offlineOnlyMode) { viewModel.setOfflineOnly(it) }
                    SettingRow("Auto-Capture on Stability", settings.autoCaptureEnabled) { viewModel.setAutoCapture(it) }
                    Text(
                        text = "Backend Sync: $backendStatus",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }
        }
        item {
            Surface(shape = RoundedCornerShape(24.dp), color = MaterialTheme.colorScheme.surface) {
                Column(modifier = Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(
                        text = "Current Plan: ${settings.subscriptionTier.name}",
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.Bold
                    )
                    Text(
                        text = "Subscriptions auto-renew via Google Play unless canceled at least 24 hours before renewal in Google Play > Payments & subscriptions.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    products.forEach { product ->
                        val priceLabel = product.subscriptionOfferDetails
                            ?.firstOrNull()
                            ?.pricingPhases
                            ?.pricingPhaseList
                            ?.firstOrNull()
                            ?.formattedPrice
                            .orEmpty()
                        Button(
                            onClick = { viewModel.launchPlayBillingPurchase(activity, product) },
                            shape = RoundedCornerShape(999.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = EmberCore, contentColor = Color.White)
                        ) {
                            Text(if (priceLabel.isNotBlank()) "Subscribe: ${product.name} ($priceLabel)" else "Subscribe: ${product.name}")
                        }
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(
                            onClick = { viewModel.billingManager.restoreActivePurchases() },
                            shape = RoundedCornerShape(999.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = ObsidianInk, contentColor = Color.White)
                        ) { Text("Restore Purchases") }
                        Button(
                            onClick = {
                                val subUri = Uri.parse(
                                    "https://play.google.com/store/account/subscriptions?package=${BuildConfig.APPLICATION_ID}"
                                )
                                activity.startActivity(Intent(Intent.ACTION_VIEW, subUri))
                            },
                            shape = RoundedCornerShape(999.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = ObsidianInk, contentColor = Color.White)
                        ) { Text("Manage in Play") }
                    }
                    if (BuildConfig.DEBUG && products.isEmpty()) {
                        Button(
                            onClick = {
                                val next = if (settings.subscriptionTier == SubscriptionTier.FREE) {
                                    SubscriptionTier.PRO_ANNUAL
                                } else {
                                    SubscriptionTier.FREE
                                }
                                viewModel.setSubscriptionTierForTesting(next)
                            },
                            shape = RoundedCornerShape(999.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = EmberCore, contentColor = Color.White)
                        ) {
                            Text(if (settings.subscriptionTier == SubscriptionTier.FREE) "Debug: Preview Pro" else "Debug: Switch to Free")
                        }
                    }
                }
            }
        }
        item {
            Surface(shape = RoundedCornerShape(24.dp), color = MaterialTheme.colorScheme.surface) {
                Column(modifier = Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("Legal & Data Safety", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(
                            onClick = {
                                val base = BuildConfig.API_BASE_URL.trimEnd('/')
                                activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("$base/privacy")))
                            },
                            shape = RoundedCornerShape(999.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = ObsidianInk, contentColor = Color.White)
                        ) { Text("Privacy Policy") }
                        Button(
                            onClick = {
                                val base = BuildConfig.API_BASE_URL.trimEnd('/')
                                activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("$base/terms")))
                            },
                            shape = RoundedCornerShape(999.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = ObsidianInk, contentColor = Color.White)
                        ) { Text("Terms of Service") }
                    }
                    Button(
                        onClick = { viewModel.clearAllLocalData() },
                        shape = RoundedCornerShape(999.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = EmberCore, contentColor = Color.White)
                    ) { Text("Delete All Local Scans") }
                    Text(
                        text = "NOVA SCAN v${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }
        }
    }
}

@Composable
private fun SettingRow(title: String, checked: Boolean, onToggle: (Boolean) -> Unit) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(title, style = MaterialTheme.typography.bodyMedium)
        Switch(checked = checked, onCheckedChange = onToggle)
    }
}
