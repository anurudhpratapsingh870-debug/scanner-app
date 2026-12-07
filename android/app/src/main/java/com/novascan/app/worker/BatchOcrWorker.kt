package com.novascan.app.worker

import android.content.Context
import android.graphics.BitmapFactory
import androidx.hilt.work.HiltWorker
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import com.novascan.app.data.local.DocumentDao
import com.novascan.app.ocr.MlKitOcrEngine
import dagger.assisted.Assisted
import dagger.assisted.AssistedInject
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

/**
 * WorkManager background worker for running batch on-device ML Kit OCR across multi-page documents
 * without blocking UI interactions or camera preview frames.
 */
@HiltWorker
class BatchOcrWorker @AssistedInject constructor(
    @Assisted context: Context,
    @Assisted params: WorkerParameters,
    private val documentDao: DocumentDao,
    private val ocrEngine: MlKitOcrEngine
) : CoroutineWorker(context, params) {

    private val json = Json { ignoreUnknownKeys = true }

    override suspend fun doWork(): Result {
        val docId = inputData.getString(KEY_DOCUMENT_ID) ?: return Result.failure()
        val docWithPages = documentDao.getDocumentById(docId) ?: return Result.failure()

        return try {
            for (page in docWithPages.orderedPages) {
                val bitmap = BitmapFactory.decodeFile(page.processedImagePath) ?: continue
                val ocr = ocrEngine.recognizeBitmap(bitmap)
                bitmap.recycle()
                documentDao.updatePage(
                    page.copy(
                        ocrText = ocr.fullText,
                        ocrBlocksJson = json.encodeToString(ocr.blocks)
                    )
                )
            }
            Result.success()
        } catch (_: Exception) {
            Result.retry()
        }
    }

    companion object {
        const val KEY_DOCUMENT_ID = "document_id"
    }
}
