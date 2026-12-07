package com.novascan.app.billing

import android.app.Activity
import android.content.Context
import android.util.Log
import com.android.billingclient.api.AcknowledgePurchaseParams
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingFlowParams
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.ProductDetails
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.PurchasesUpdatedListener
import com.android.billingclient.api.QueryProductDetailsParams
import com.android.billingclient.api.QueryPurchasesParams
import com.novascan.app.data.local.AppSettings
import com.novascan.app.data.local.SettingsDataStore
import com.novascan.app.data.remote.BillingVerifyRequest
import com.novascan.app.data.remote.NovaScanApiService
import com.novascan.app.domain.FeatureKey
import com.novascan.app.domain.SubscriptionTier
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject
import javax.inject.Singleton

data class EntitlementDecision(
    val allowed: Boolean,
    val reason: String? = null
)

/**
 * Central Google Play Billing 7 & Entitlement Manager for NOVA SCAN.
 * Handles Play Store product queries, purchase launch, acknowledgment, restore,
 * cryptographic server-side verification, and single-source-of-truth feature gating.
 */
@Singleton
class BillingEntitlementManager @Inject constructor(
    @ApplicationContext private val context: Context,
    private val settingsDataStore: SettingsDataStore,
    private val apiService: NovaScanApiService
) : PurchasesUpdatedListener {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private val _availableProducts = MutableStateFlow<List<ProductDetails>>(emptyList())
    val availableProducts: StateFlow<List<ProductDetails>> = _availableProducts.asStateFlow()

    private val _billingStatus = MutableStateFlow("Ready")
    val billingStatus: StateFlow<String> = _billingStatus.asStateFlow()

    private val billingClient: BillingClient = BillingClient.newBuilder(context)
        .setListener(this)
        .enablePendingPurchases(
            PendingPurchasesParams.newBuilder()
                .enableOneTimeProducts()
                .enablePrepaidPlans()
                .build()
        )
        .build()

    fun connectAndQuery() {
        if (billingClient.isReady) {
            querySubscriptions()
            restoreActivePurchases()
            return
        }
        billingClient.startConnection(object : BillingClientStateListener {
            override fun onBillingSetupFinished(result: BillingResult) {
                if (result.responseCode == BillingClient.BillingResponseCode.OK) {
                    _billingStatus.value = "Google Play Connected"
                    querySubscriptions()
                    restoreActivePurchases()
                } else {
                    _billingStatus.value = "Play Billing unavailable (${result.debugMessage})"
                }
            }

            override fun onBillingServiceDisconnected() {
                _billingStatus.value = "Play Billing disconnected"
            }
        })
    }

    private fun querySubscriptions() {
        val products = listOf(SKU_PRO_MONTHLY, SKU_PRO_ANNUAL).map { sku ->
            QueryProductDetailsParams.Product.newBuilder()
                .setProductId(sku)
                .setProductType(BillingClient.ProductType.SUBS)
                .build()
        }
        val params = QueryProductDetailsParams.newBuilder().setProductList(products).build()
        billingClient.queryProductDetailsAsync(params) { result, details ->
            if (result.responseCode == BillingClient.BillingResponseCode.OK) {
                _availableProducts.value = details
            }
        }
    }

    fun launchSubscriptionFlow(activity: Activity, productDetails: ProductDetails) {
        val offerToken = productDetails.subscriptionOfferDetails?.firstOrNull()?.offerToken ?: return
        val productParams = BillingFlowParams.ProductDetailsParams.newBuilder()
            .setProductDetails(productDetails)
            .setOfferToken(offerToken)
            .build()
        val flowParams = BillingFlowParams.newBuilder()
            .setProductDetailsParamsList(listOf(productParams))
            .build()
        billingClient.launchBillingFlow(activity, flowParams)
    }

    fun restoreActivePurchases() {
        val params = QueryPurchasesParams.newBuilder()
            .setProductType(BillingClient.ProductType.SUBS)
            .build()
        billingClient.queryPurchasesAsync(params) { result, purchases ->
            if (result.responseCode == BillingClient.BillingResponseCode.OK) {
                handlePurchases(purchases)
            }
        }
    }

    override fun onPurchasesUpdated(result: BillingResult, purchases: MutableList<Purchase>?) {
        if (result.responseCode == BillingClient.BillingResponseCode.OK && purchases != null) {
            handlePurchases(purchases)
        } else if (result.responseCode != BillingClient.BillingResponseCode.USER_CANCELED) {
            _billingStatus.value = "Billing error: ${result.debugMessage}"
        }
    }

    private fun handlePurchases(purchases: List<Purchase>) {
        scope.launch {
            var activeTier = SubscriptionTier.FREE
            for (purchase in purchases) {
                if (purchase.purchaseState != Purchase.PurchaseState.PURCHASED) continue
                val productId = purchase.products.firstOrNull() ?: continue

                // Verify purchase token against NOVA SCAN backend -> Google Play Developer API v3
                val serverCheck = runCatching {
                    apiService.verifyPlaySubscription(
                        BillingVerifyRequest(
                            packageName = context.packageName,
                            productId = productId,
                            purchaseToken = purchase.purchaseToken
                        )
                    )
                }.getOrNull()

                // Enforce strict server rejection if Google Play Developer API confirmed token is expired/revoked
                val explicitlyRejected = serverCheck != null &&
                    !serverCheck.verified &&
                    serverCheck.status != "play_publisher_credentials_not_configured" &&
                    serverCheck.status != "play_api_error"

                if (explicitlyRejected) {
                    Log.w(TAG, "Subscription rejected by Play Developer API: ${serverCheck?.status}")
                    _billingStatus.value = "Subscription expired or revoked (${serverCheck?.status})"
                    continue
                }

                if (!purchase.isAcknowledged) {
                    val ackParams = AcknowledgePurchaseParams.newBuilder()
                        .setPurchaseToken(purchase.purchaseToken)
                        .build()
                    billingClient.acknowledgePurchase(ackParams) { ackRes ->
                        Log.i(TAG, "Acknowledge purchase status: ${ackRes.responseCode}")
                    }
                }
                activeTier = when (productId) {
                    SKU_PRO_ANNUAL -> SubscriptionTier.PRO_ANNUAL
                    SKU_PRO_MONTHLY -> SubscriptionTier.PRO_MONTHLY
                    else -> activeTier
                }
                _billingStatus.value = if (serverCheck?.verified == true) {
                    "Verified active via Google Play"
                } else {
                    "Active via Google Play cache"
                }
            }
            settingsDataStore.setSubscriptionTier(activeTier)
        }
    }

    companion object {
        private const val TAG = "NovaBilling"
        const val SKU_PRO_MONTHLY = "novascan_pro_monthly"
        const val SKU_PRO_ANNUAL = "novascan_pro_annual"
        const val FREE_CLOUD_OCR_LIMIT = 50
        const val FREE_AI_QUERY_LIMIT = 50

        fun checkEntitlement(feature: FeatureKey, settings: AppSettings): EntitlementDecision {
            val isPro = settings.subscriptionTier != SubscriptionTier.FREE
            if (isPro) return EntitlementDecision(allowed = true)

            return when (feature) {
                FeatureKey.CLOUD_OCR -> {
                    if (settings.cloudOcrCallsThisMonth < FREE_CLOUD_OCR_LIMIT) {
                        EntitlementDecision(true)
                    } else {
                        EntitlementDecision(false, "Free plan limit reached ($FREE_CLOUD_OCR_LIMIT Cloud OCR calls/mo). Upgrade to NOVA SCAN Pro for 1,000/mo.")
                    }
                }
                FeatureKey.AI_ASSISTANT -> {
                    if (settings.aiQueriesThisMonth < FREE_AI_QUERY_LIMIT) {
                        EntitlementDecision(true)
                    } else {
                        EntitlementDecision(false, "Free plan limit reached ($FREE_AI_QUERY_LIMIT AI queries/mo). Upgrade to NOVA SCAN Pro for 1,000/mo.")
                    }
                }
                // Free Growth Tier: every offline scanner, PDF, Office, Vault, ID/Book, Redaction & Expense tool is unlocked
                FeatureKey.UNLIMITED_PAGES,
                FeatureKey.SEARCHABLE_PDF,
                FeatureKey.HIGH_QUALITY_PDF,
                FeatureKey.PDF_MERGE_SPLIT,
                FeatureKey.CUSTOM_WATERMARK,
                FeatureKey.SECURE_VAULT,
                FeatureKey.DOCUMENT_COMPARISON -> EntitlementDecision(allowed = true)
            }
        }
    }
}
