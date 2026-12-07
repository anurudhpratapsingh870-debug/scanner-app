package com.novascan.app.data.remote

import kotlinx.serialization.Serializable
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.POST

@Serializable
data class HealthResponse(
    val ok: Boolean,
    val service: String,
    val model: String,
    val aiConfigured: Boolean
)

@Serializable
data class CloudOcrRequest(val imageDataUrl: String)

@Serializable
data class TableDto(
    val title: String = "",
    val headers: List<String> = emptyList(),
    val rows: List<List<String>> = emptyList()
)

@Serializable
data class CloudOcrResponse(
    val extractedText: String = "",
    val language: String = "English",
    val docType: String = "General",
    val suggestedFilename: String = "Scanned_Document.pdf",
    val summary: String = "",
    val keyPoints: List<String> = emptyList(),
    val tables: List<TableDto> = emptyList()
)

@Serializable
data class SummarizeRequest(val text: String, val title: String)

@Serializable
data class SummarizeResponse(
    val summary: String = "",
    val keyPoints: List<String> = emptyList(),
    val actionItems: List<String> = emptyList()
)

@Serializable
data class TranslateRequest(val text: String, val targetLanguage: String)

@Serializable
data class TranslateResponse(
    val detectedSourceLanguage: String = "",
    val translatedText: String = ""
)

@Serializable
data class ExtractTableRequest(
    val text: String = "",
    val imageDataUrl: String? = null
)

@Serializable
data class ExtractTableResponse(
    val tables: List<TableDto> = emptyList()
)

@Serializable
data class QaMessageDto(val role: String, val text: String)

@Serializable
data class QaRequest(
    val question: String,
    val documentTitle: String,
    val documentText: String,
    val history: List<QaMessageDto> = emptyList()
)

@Serializable
data class QaResponse(
    val answer: String = "",
    val citations: List<String> = emptyList()
)

@Serializable
data class BillingVerifyRequest(
    val packageName: String,
    val productId: String,
    val purchaseToken: String
)

@Serializable
data class BillingVerifyResponse(
    val verified: Boolean = false,
    val status: String? = null,
    val tier: String? = null,
    val expiryTime: String? = null,
    val autoRenewing: Boolean? = null,
    val orderId: String? = null,
    val error: String? = null
)

interface NovaScanApiService {
    @GET("api/health")
    suspend fun checkHealth(): HealthResponse

    @POST("api/ai/ocr")
    suspend fun runCloudOcr(@Body body: CloudOcrRequest): CloudOcrResponse

    @POST("api/ai/summarize")
    suspend fun summarize(@Body body: SummarizeRequest): SummarizeResponse

    @POST("api/ai/translate")
    suspend fun translate(@Body body: TranslateRequest): TranslateResponse

    @POST("api/ai/extract-table")
    suspend fun extractTables(@Body body: ExtractTableRequest): ExtractTableResponse

    @POST("api/ai/qa")
    suspend fun askDocument(@Body body: QaRequest): QaResponse

    @POST("api/billing/verify")
    suspend fun verifyPlaySubscription(@Body body: BillingVerifyRequest): BillingVerifyResponse
}
