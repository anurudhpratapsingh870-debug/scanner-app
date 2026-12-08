package com.novascan.app.data.repository

import android.content.Context
import android.graphics.Bitmap
import com.novascan.app.data.local.DocumentDao
import com.novascan.app.data.local.DocumentEntity
import com.novascan.app.data.local.DocumentWithPages
import com.novascan.app.data.local.PageEntity
import com.novascan.app.data.local.VaultDao
import com.novascan.app.data.local.VaultEntity
import com.novascan.app.domain.FilterPreset
import com.novascan.app.domain.ImageAdjustments
import com.novascan.app.domain.QuadPoints
import com.novascan.app.ocr.MlKitOcrEngine
import com.novascan.app.security.KeystoreVaultManager
import com.novascan.app.vision.OpenCvImageProcessor
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.File
import java.io.FileOutputStream
import java.util.UUID
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Single source of truth for document persistence, non-destructive image reprocessing,
 * blemish cleanup saves, page reordering/deletion, trash/restore, atomic file writes,
 * and hardware-backed Secure Vault AES-256-GCM encryption.
 */
@Singleton
class DocumentRepository @Inject constructor(
    @ApplicationContext private val context: Context,
    private val documentDao: DocumentDao,
    private val vaultDao: VaultDao,
    private val imageProcessor: OpenCvImageProcessor,
    private val ocrEngine: MlKitOcrEngine,
    private val vaultManager: KeystoreVaultManager
) {
    private val json = Json { ignoreUnknownKeys = true }
    private val docsDir: File get() = File(context.filesDir, "documents").apply { mkdirs() }
    private val vaultDir: File get() = File(context.filesDir, "vault").apply { mkdirs() }
    private val batchDraftFile: File get() = File(context.filesDir, "batch_draft_v1.json")

    fun observeDocuments(): Flow<List<DocumentWithPages>> = documentDao.observeAllDocuments()

    fun observeDocument(id: String): Flow<DocumentWithPages?> = documentDao.observeDocumentById(id)

    /**
     * Uses SQLite FTS4 full-text search index (`pages_fts MATCH`) for <10ms search across 1,000+ pages,
     * falling back to substring LIKE for punctuation/currency queries.
     */
    fun searchDocuments(query: String): Flow<List<DocumentWithPages>> {
        val trimmed = query.trim()
        if (trimmed.isEmpty()) return documentDao.observeAllDocuments()
        val tokens = Regex("[A-Za-z0-9]{2,}").findAll(trimmed).map { "${it.value}*" }.toList()
        return if (tokens.isNotEmpty()) {
            documentDao.searchDocumentsFts(ftsQuery = tokens.joinToString(" "), rawQuery = trimmed)
        } else {
            documentDao.searchDocuments(trimmed)
        }
    }

    fun observeVaultEntries(): Flow<List<VaultEntity>> = vaultDao.observeVaultEntries()

    /**
     * Crash-safe batch draft persistence: writes each captured scan page path & quad to disk
     * immediately so an OS process kill mid-batch never loses captured pages.
     */
    suspend fun saveBatchDraft(files: List<File>, quads: List<QuadPoints>) = withContext(Dispatchers.IO) {
        if (files.isEmpty()) {
            if (batchDraftFile.exists()) batchDraftFile.delete()
            return@withContext
        }
        val record = com.novascan.app.domain.BatchDraftRecord(
            filePaths = files.map { it.absolutePath },
            quads = quads,
            updatedAt = System.currentTimeMillis()
        )
        val tmp = File(context.filesDir, "batch_draft_v1.json.tmp")
        tmp.writeText(json.encodeToString(record), Charsets.UTF_8)
        if (batchDraftFile.exists()) batchDraftFile.delete()
        tmp.renameTo(batchDraftFile)
    }

    suspend fun loadBatchDraft(): Pair<List<File>, List<QuadPoints>> = withContext(Dispatchers.IO) {
        if (!batchDraftFile.exists()) return@withContext emptyList<File>() to emptyList()
        runCatching {
            val parsed = json.decodeFromString<com.novascan.app.domain.BatchDraftRecord>(
                batchDraftFile.readText(Charsets.UTF_8)
            )
            val validPairs = parsed.filePaths.mapIndexedNotNull { idx, path ->
                val f = File(path)
                if (f.exists() && f.length() > 0L) {
                    f to (parsed.quads.getOrNull(idx) ?: QuadPoints())
                } else {
                    null
                }
            }
            validPairs.map { it.first } to validPairs.map { it.second }
        }.getOrDefault(emptyList<File>() to emptyList())
    }

    suspend fun clearBatchDraft() = withContext(Dispatchers.IO) {
        if (batchDraftFile.exists()) batchDraftFile.delete()
    }

    suspend fun createDocumentFromCaptures(
        capturedFiles: List<File>,
        quads: List<QuadPoints>,
        defaultFilter: FilterPreset = FilterPreset.AUTO_ENHANCE
    ): String = withContext(Dispatchers.IO) {
        val docId = "doc-${UUID.randomUUID()}"
        val folder = File(docsDir, docId).apply { mkdirs() }
        val pageEntities = mutableListOf<PageEntity>()
        var detectedType = "General"
        var suggestedName = "NovaScan_${System.currentTimeMillis()}.pdf"
        var totalSize = 0L

        capturedFiles.forEachIndexed { index, sourceFile ->
            val pageId = "pg-${UUID.randomUUID()}"
            val origTarget = File(folder, "${pageId}_orig.jpg")
            sourceFile.copyTo(origTarget, overwrite = true)

            val sourceBitmap = imageProcessor.decodeOrientedBitmap(origTarget)
            val quad = quads.getOrElse(index) {
                val mat = org.opencv.core.Mat()
                org.opencv.android.Utils.bitmapToMat(sourceBitmap, mat)
                val res = imageProcessor.detectDocumentQuad(mat)
                mat.release()
                res.quad
            }

            val adjustments = ImageAdjustments()
            val enhancedBitmap = imageProcessor.processDocumentPage(
                sourceBitmap = sourceBitmap,
                quad = quad,
                rotationDegrees = 0,
                filter = defaultFilter,
                adjustments = adjustments
            )
            sourceBitmap.recycle()

            val procTarget = File(folder, "${pageId}_proc.jpg")
            writeBitmapAtomically(enhancedBitmap, procTarget, 92)
            totalSize += procTarget.length()

            val ocr = runCatching { ocrEngine.recognizeBitmap(enhancedBitmap) }.getOrNull()
            if (index == 0 && ocr != null) {
                detectedType = ocr.docType.label
                suggestedName = ocr.suggestedFilename
            }

            pageEntities += PageEntity(
                id = pageId,
                documentId = docId,
                pageNumber = index + 1,
                originalImagePath = origTarget.absolutePath,
                processedImagePath = procTarget.absolutePath,
                width = enhancedBitmap.width,
                height = enhancedBitmap.height,
                quadJson = json.encodeToString(quad),
                rotationDegrees = 0,
                filterPreset = defaultFilter.name,
                adjustmentsJson = json.encodeToString(adjustments),
                ocrText = ocr?.fullText.orEmpty(),
                ocrBlocksJson = json.encodeToString(ocr?.blocks.orEmpty())
            )
            enhancedBitmap.recycle()
        }

        documentDao.upsertDocument(
            DocumentEntity(
                id = docId,
                title = suggestedName,
                docType = detectedType,
                suggestedFilename = suggestedName,
                sizeBytes = totalSize
            )
        )
        documentDao.upsertPages(pageEntities)
        clearBatchDraft()
        docId
    }

    suspend fun reprocessPage(
        page: PageEntity,
        newQuad: QuadPoints? = null,
        newRotation: Int? = null,
        newFilter: FilterPreset? = null,
        newAdjustments: ImageAdjustments? = null,
        useProxyResolution: Boolean = true
    ) = withContext(Dispatchers.IO) {
        val quad = newQuad ?: json.decodeFromString(page.quadJson)
        val rotation = newRotation ?: page.rotationDegrees
        val filter = newFilter ?: FilterPreset.valueOf(page.filterPreset)
        val adjustments = newAdjustments ?: json.decodeFromString(page.adjustmentsJson)

        val maxDim = if (useProxyResolution) {
            OpenCvImageProcessor.PROXY_MAX_DIMENSION
        } else {
            OpenCvImageProcessor.FULL_MAX_DIMENSION
        }
        val original = imageProcessor.decodeOrientedBitmap(File(page.originalImagePath), maxDimension = maxDim)
        val processed = imageProcessor.processDocumentPage(
            sourceBitmap = original,
            quad = quad,
            rotationDegrees = rotation,
            filter = filter,
            adjustments = adjustments,
            cacheKeyPrefix = if (useProxyResolution) "${page.id}_$maxDim" else null
        )
        original.recycle()

        val procFile = File(page.processedImagePath)
        writeBitmapAtomically(processed, procFile, 92)

        documentDao.updatePage(
            page.copy(
                width = processed.width,
                height = processed.height,
                quadJson = json.encodeToString(quad),
                rotationDegrees = rotation,
                filterPreset = filter.name,
                adjustmentsJson = json.encodeToString(adjustments)
            )
        )
        processed.recycle()
    }

    suspend fun applyFilterToAllPages(docId: String, filter: FilterPreset) = withContext(Dispatchers.IO) {
        val full = documentDao.getDocumentById(docId) ?: return@withContext
        full.orderedPages.forEach { page ->
            reprocessPage(page = page, newFilter = filter, useProxyResolution = true)
        }
    }

    /**
     * Promotes any pages that were edited interactively at proxy resolution (<= 1280px)
     * up to full sensor resolution (3200px) from their preserved original capture prior to final PDF export.
     */
    suspend fun promoteDocumentPagesToFullResolution(docId: String): DocumentWithPages? = withContext(Dispatchers.IO) {
        val current = documentDao.getDocumentById(docId) ?: return@withContext null
        current.orderedPages.forEach { page ->
            if (kotlin.math.max(page.width, page.height) <= OpenCvImageProcessor.PROXY_MAX_DIMENSION) {
                reprocessPage(page = page, useProxyResolution = false)
            }
        }
        documentDao.getDocumentById(docId)
    }

    /**
     * Persists a manually cleaned bitmap from the Clean Up blemish eraser brush
     * without altering the original preserved capture.
     */
    suspend fun saveCleanedPageBitmap(page: PageEntity, cleanedBitmap: Bitmap) = withContext(Dispatchers.IO) {
        val procFile = File(page.processedImagePath)
        writeBitmapAtomically(cleanedBitmap, procFile, 92)
        documentDao.updatePage(page.copy(width = cleanedBitmap.width, height = cleanedBitmap.height))
    }

    /**
     * Permanently burns PII redactions & form stamps into both processed and original
     * image files on disk and persists the scrubbed OCR text layer.
     */
    suspend fun saveRedactedPageBitmap(
        page: PageEntity,
        redactedBitmap: Bitmap,
        updatedOcrText: String
    ) = withContext(Dispatchers.IO) {
        val procFile = File(page.processedImagePath)
        val origFile = File(page.originalImagePath)
        writeBitmapAtomically(redactedBitmap, procFile, 92)
        writeBitmapAtomically(redactedBitmap, origFile, 92)
        documentDao.updatePage(
            page.copy(
                width = redactedBitmap.width,
                height = redactedBitmap.height,
                ocrText = updatedOcrText
            )
        )
    }

    suspend fun deletePage(docId: String, pageId: String) = withContext(Dispatchers.IO) {
        val full = documentDao.getDocumentById(docId) ?: return@withContext
        if (full.pages.size <= 1) return@withContext
        documentDao.deletePageById(pageId)
        val remaining = full.orderedPages.filterNot { it.id == pageId }
            .mapIndexed { idx, pg -> pg.copy(pageNumber = idx + 1) }
        documentDao.upsertPages(remaining)
    }

    suspend fun movePage(docId: String, fromIndex: Int, delta: Int) = withContext(Dispatchers.IO) {
        val full = documentDao.getDocumentById(docId) ?: return@withContext
        val list = full.orderedPages.toMutableList()
        val toIndex = fromIndex + delta
        if (fromIndex !in list.indices || toIndex !in list.indices) return@withContext
        val moved = list.removeAt(fromIndex)
        list.add(toIndex, moved)
        val renumbered = list.mapIndexed { idx, pg -> pg.copy(pageNumber = idx + 1) }
        documentDao.upsertPages(renumbered)
    }

    suspend fun updateDocumentMeta(doc: DocumentEntity) {
        documentDao.upsertDocument(doc.copy(updatedAt = System.currentTimeMillis()))
    }

    suspend fun moveToTrash(doc: DocumentEntity) {
        documentDao.upsertDocument(
            doc.copy(trashed = true, trashedAt = System.currentTimeMillis(), updatedAt = System.currentTimeMillis())
        )
    }

    suspend fun restoreFromTrash(doc: DocumentEntity) {
        documentDao.upsertDocument(
            doc.copy(trashed = false, trashedAt = null, updatedAt = System.currentTimeMillis())
        )
    }

    suspend fun deleteDocumentPermanently(docId: String) = withContext(Dispatchers.IO) {
        documentDao.deleteDocumentPermanently(docId)
        File(docsDir, docId).deleteRecursively()
    }

    suspend fun encryptDocumentIntoVault(docId: String) = withContext(Dispatchers.IO) {
        val full = documentDao.getDocumentById(docId) ?: return@withContext
        val payloadText = buildString {
            appendLine(full.document.title)
            appendLine(full.document.docType)
            full.orderedPages.forEach { p ->
                appendLine("--- Page ${p.pageNumber} ---")
                appendLine(p.ocrText)
            }
        }
        val encrypted = vaultManager.encrypt(payloadText.toByteArray(Charsets.UTF_8))
        val outFile = File(vaultDir, "$docId.enc")
        outFile.writeBytes(encrypted.ciphertext)
        vaultDao.insertVaultEntry(
            VaultEntity(
                id = docId,
                encryptedPayloadPath = outFile.absolutePath,
                ivBase64 = encrypted.ivBase64
            )
        )
        documentDao.upsertDocument(full.document.copy(archived = true, updatedAt = System.currentTimeMillis()))
    }

    suspend fun decryptVaultEntry(entry: VaultEntity): String = withContext(Dispatchers.IO) {
        val cipherBytes = File(entry.encryptedPayloadPath).readBytes()
        String(vaultManager.decrypt(cipherBytes, entry.ivBase64), Charsets.UTF_8)
    }

    suspend fun removeVaultEntry(entry: VaultEntity) = withContext(Dispatchers.IO) {
        File(entry.encryptedPayloadPath).delete()
        vaultDao.deleteVaultEntry(entry.id)
    }

    private fun writeBitmapAtomically(bitmap: Bitmap, dest: File, quality: Int) {
        val temp = File(dest.parentFile, "${dest.name}.tmp")
        FileOutputStream(temp).use { fos ->
            bitmap.compress(Bitmap.CompressFormat.JPEG, quality, fos)
            fos.fd.sync()
        }
        if (dest.exists()) dest.delete()
        check(temp.renameTo(dest)) { "Atomic image write failed for ${dest.name}" }
    }
}
