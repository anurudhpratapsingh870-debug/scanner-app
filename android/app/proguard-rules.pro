# NOVA SCAN ProGuard / R8 Release Rules (Google Play App Bundle)

# Kotlinx Serialization
-keepattributes *Annotation*, InnerClasses, Signature, EnclosingMethod
-dontnote kotlinx.serialization.AnnotationsKt
-keepclassmembers class kotlinx.serialization.json.** {
    *** Companion;
}
-keepclasseswithmembers class kotlinx.serialization.json.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keep,includedescriptorclasses class com.novascan.app.data.remote.**$$serializer { *; }
-keepclassmembers class com.novascan.app.data.remote.** {
    *** Companion;
}
-keep class com.novascan.app.data.remote.** { *; }

# Retrofit & OkHttp
-keepattributes RuntimeVisibleAnnotations, RuntimeVisibleParameterAnnotations
-keepclassmembers,allowshrinking,allowobfuscation interface * {
    @retrofit2.http.* <methods>;
}
-dontwarn okhttp3.**
-dontwarn okio.**
-dontwarn retrofit2.**

# Room Entities, FTS4 Virtual Tables & DAOs
-keep class * extends androidx.room.RoomDatabase
-keep @androidx.room.Entity class *
-keep @androidx.room.Fts4 class *
-keep class com.novascan.app.data.local.** { *; }
-keep class com.novascan.app.domain.** { *; }
-keep,includedescriptorclasses class com.novascan.app.domain.**$$serializer { *; }
-keep class com.novascan.app.vision.** { *; }
-keep class com.novascan.app.export.** { *; }
-keep class com.novascan.app.finance.** { *; }
-keep class com.novascan.app.ocr.** { *; }

# OpenCV JNI bridge
-keep class org.opencv.** { *; }
-dontwarn org.opencv.**

# Google ML Kit Text Recognition & Barcode Scanning
-keep class com.google.mlkit.** { *; }
-dontwarn com.google.mlkit.**

# CameraX
-keep class androidx.camera.** { *; }

# Google Play Billing 7
-keep class com.android.billingclient.api.** { *; }
-dontwarn com.android.billingclient.api.**
