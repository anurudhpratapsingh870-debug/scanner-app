package com.novascan.app

import android.app.Application
import android.util.Log
import androidx.hilt.work.HiltWorkerFactory
import androidx.work.Configuration
import dagger.hilt.android.HiltAndroidApp
import org.opencv.android.OpenCVLoader
import javax.inject.Inject

@HiltAndroidApp
class NovaScanApp : Application(), Configuration.Provider {

    @Inject
    lateinit var workerFactory: HiltWorkerFactory

    override val workManagerConfiguration: Configuration
        get() = Configuration.Builder()
            .setWorkerFactory(workerFactory)
            .build()

    override fun onCreate() {
        super.onCreate()
        val loaded = OpenCVLoader.initLocal()
        if (loaded) {
            Log.i(TAG, "OpenCV native library initialized successfully")
        } else {
            Log.e(TAG, "Failed to initialize OpenCV native library")
        }
    }

    companion object {
        private const val TAG = "NovaScanApp"
    }
}
