package com.novascan.app.data.local

import android.content.Context
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.novascan.app.domain.FilterPreset
import com.novascan.app.domain.SubscriptionTier
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import javax.inject.Inject
import javax.inject.Singleton

private val Context.dataStore by preferencesDataStore(name = "nova_scan_settings")

data class AppSettings(
    val darkMode: Boolean = false,
    val offlineOnlyMode: Boolean = false,
    val cloudAiConsentGranted: Boolean = false,
    val autoCaptureEnabled: Boolean = true,
    val defaultFilter: FilterPreset = FilterPreset.AUTO_ENHANCE,
    val subscriptionTier: SubscriptionTier = SubscriptionTier.FREE,
    val cloudOcrCallsThisMonth: Int = 0,
    val aiQueriesThisMonth: Int = 0
)

@Singleton
class SettingsDataStore @Inject constructor(
    @ApplicationContext private val context: Context
) {
    private object Keys {
        val DARK_MODE = booleanPreferencesKey("dark_mode")
        val OFFLINE_ONLY = booleanPreferencesKey("offline_only")
        val CLOUD_AI_CONSENT = booleanPreferencesKey("cloud_ai_consent")
        val AUTO_CAPTURE = booleanPreferencesKey("auto_capture")
        val DEFAULT_FILTER = stringPreferencesKey("default_filter")
        val SUBSCRIPTION_TIER = stringPreferencesKey("subscription_tier")
        val CLOUD_OCR_CALLS = intPreferencesKey("cloud_ocr_calls")
        val AI_QUERIES = intPreferencesKey("ai_queries")
    }

    val settingsFlow: Flow<AppSettings> = context.dataStore.data.map { prefs ->
        AppSettings(
            darkMode = prefs[Keys.DARK_MODE] ?: false,
            offlineOnlyMode = prefs[Keys.OFFLINE_ONLY] ?: false,
            cloudAiConsentGranted = prefs[Keys.CLOUD_AI_CONSENT] ?: false,
            autoCaptureEnabled = prefs[Keys.AUTO_CAPTURE] ?: true,
            defaultFilter = runCatching {
                FilterPreset.valueOf(prefs[Keys.DEFAULT_FILTER] ?: FilterPreset.AUTO_ENHANCE.name)
            }.getOrDefault(FilterPreset.AUTO_ENHANCE),
            subscriptionTier = runCatching {
                SubscriptionTier.valueOf(prefs[Keys.SUBSCRIPTION_TIER] ?: SubscriptionTier.FREE.name)
            }.getOrDefault(SubscriptionTier.FREE),
            cloudOcrCallsThisMonth = prefs[Keys.CLOUD_OCR_CALLS] ?: 0,
            aiQueriesThisMonth = prefs[Keys.AI_QUERIES] ?: 0
        )
    }

    suspend fun setDarkMode(enabled: Boolean) {
        context.dataStore.edit { it[Keys.DARK_MODE] = enabled }
    }

    suspend fun setOfflineOnly(enabled: Boolean) {
        context.dataStore.edit { it[Keys.OFFLINE_ONLY] = enabled }
    }

    suspend fun setCloudAiConsent(granted: Boolean) {
        context.dataStore.edit { it[Keys.CLOUD_AI_CONSENT] = granted }
    }

    suspend fun setAutoCapture(enabled: Boolean) {
        context.dataStore.edit { it[Keys.AUTO_CAPTURE] = enabled }
    }

    suspend fun setSubscriptionTier(tier: SubscriptionTier) {
        context.dataStore.edit { it[Keys.SUBSCRIPTION_TIER] = tier.name }
    }

    suspend fun incrementCloudOcrCalls() {
        context.dataStore.edit {
            it[Keys.CLOUD_OCR_CALLS] = (it[Keys.CLOUD_OCR_CALLS] ?: 0) + 1
        }
    }

    suspend fun incrementAiQueries() {
        context.dataStore.edit {
            it[Keys.AI_QUERIES] = (it[Keys.AI_QUERIES] ?: 0) + 1
        }
    }
}
