package com.novascan.app.ui.screens

import android.app.Activity
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas as AndroidCanvas
import android.graphics.Color as AndroidColor
import android.graphics.Paint as AndroidPaint
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.AutoFixHigh
import androidx.compose.material.icons.rounded.Crop
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.PictureAsPdf
import androidx.compose.material.icons.rounded.RotateRight
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Slider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.novascan.app.data.local.DocumentWithPages
import com.novascan.app.domain.FilterPreset
import com.novascan.app.domain.ImageAdjustments
import com.novascan.app.domain.NormalizedPoint
import com.novascan.app.domain.PdfExportOptions
import com.novascan.app.domain.QuadPoints
import com.novascan.app.ui.NovaScanViewModel
import com.novascan.app.ui.theme.AmberGlow
import com.novascan.app.ui.theme.EmberCore
import com.novascan.app.ui.theme.ObsidianInk
import kotlinx.serialization.json.Json
import kotlin.math.hypot

private enum class EditorToolMode(val label: String) {
    PREVIEW("Preview"),
    CROP("Crop"),
    CLEANUP("Clean Up")
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DocumentEditorScreen(
    activity: Activity,
    doc: DocumentWithPages,
    viewModel: NovaScanViewModel,
    onBack: () -> Unit
) {
    val pages = doc.orderedPages
    var activePageIndex by remember { mutableIntStateOf(0) }
    val activePage = pages.getOrNull(activePageIndex.coerceIn(0, (pages.size - 1).coerceAtLeast(0))) ?: return

    var toolMode by remember { mutableStateOf(EditorToolMode.PREVIEW) }
    val json = remember { Json { ignoreUnknownKeys = true } }

    var cropQuad by remember(activePage.id, activePage.quadJson) {
        mutableStateOf(runCatching { json.decodeFromString<QuadPoints>(activePage.quadJson) }.getOrDefault(QuadPoints()))
    }
    var activeCornerIdx by remember { mutableIntStateOf(-1) }

    val eraserStrokes = remember(activePage.id, toolMode) { mutableStateListOf<Offset>() }

    var brightness by remember(activePage.id) {
        mutableStateOf(
            runCatching { json.decodeFromString<ImageAdjustments>(activePage.adjustmentsJson).brightness }.getOrDefault(0)
        )
    }
    var contrast by remember(activePage.id) {
        mutableStateOf(
            runCatching { json.decodeFromString<ImageAdjustments>(activePage.adjustmentsJson).contrast }.getOrDefault(0)
        )
    }
    var sharpness by remember(activePage.id) {
        mutableStateOf(
            runCatching { json.decodeFromString<ImageAdjustments>(activePage.adjustmentsJson).sharpness }.getOrDefault(20)
        )
    }

    val previewBitmap = remember(
        activePage.processedImagePath,
        activePage.filterPreset,
        activePage.rotationDegrees,
        activePage.adjustmentsJson,
        toolMode
    ) {
        val path = if (toolMode == EditorToolMode.CROP) activePage.originalImagePath else activePage.processedImagePath
        BitmapFactory.decodeFile(path)
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Column {
                        Text(doc.document.title, maxLines = 1, style = MaterialTheme.typography.titleMedium)
                        Text(
                            "${doc.document.docType} · Page ${activePage.pageNumber}/${pages.size}",
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = "Back")
                    }
                },
                actions = {
                    IconButton(onClick = { viewModel.rotatePage(activePage) }) {
                        Icon(Icons.Rounded.RotateRight, contentDescription = "Rotate 90 degrees")
                    }
                    if (pages.size > 1) {
                        IconButton(onClick = {
                            viewModel.deletePage(doc.document.id, activePage.id)
                            activePageIndex = (activePageIndex - 1).coerceAtLeast(0)
                        }) {
                            Icon(Icons.Rounded.Delete, contentDescription = "Delete page")
                        }
                    }
                    Button(
                        onClick = {
                            viewModel.exportAndSharePdf(
                                activity = activity,
                                doc = doc,
                                options = PdfExportOptions(searchableOcrLayer = true, includePageNumbers = true),
                                stampSignature = true
                            )
                        },
                        shape = RoundedCornerShape(999.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = ObsidianInk, contentColor = Color.White),
                        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp)
                    ) {
                        Icon(Icons.Rounded.PictureAsPdf, contentDescription = null)
                        Text(" PDF", fontSize = 12.sp)
                    }
                }
            )
        }
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            // Editor Mode Switcher (Preview | 4-Corner Perspective Crop | Clean Up Eraser)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                EditorToolMode.entries.forEach { m ->
                    val selected = toolMode == m
                    Surface(
                        onClick = { toolMode = m },
                        shape = RoundedCornerShape(999.dp),
                        color = if (selected) ObsidianInk else MaterialTheme.colorScheme.surface
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            if (m == EditorToolMode.CROP) {
                                Icon(Icons.Rounded.Crop, contentDescription = null, tint = if (selected) Color.White else MaterialTheme.colorScheme.onSurface)
                            } else if (m == EditorToolMode.CLEANUP) {
                                Icon(Icons.Rounded.AutoFixHigh, contentDescription = null, tint = if (selected) Color.White else MaterialTheme.colorScheme.onSurface)
                            }
                            Text(
                                text = m.label,
                                color = if (selected) Color.White else MaterialTheme.colorScheme.onSurface,
                                fontSize = 12.sp
                            )
                        }
                    }
                }
            }

            // Document Stage (Interactive Cropper / Blemish Eraser / Preview)
            Surface(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(380.dp),
                shape = RoundedCornerShape(24.dp),
                color = Color.White
            ) {
                Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    if (previewBitmap != null) {
                        Image(
                            bitmap = previewBitmap.asImageBitmap(),
                            contentDescription = "Scanned page preview",
                            contentScale = ContentScale.FillBounds,
                            modifier = Modifier.fillMaxSize()
                        )
                    }

                    // Interactive 4-Corner Perspective Cropper
                    if (toolMode == EditorToolMode.CROP) {
                        Canvas(
                            modifier = Modifier
                                .fillMaxSize()
                                .pointerInput(cropQuad) {
                                    detectDragGestures(
                                        onDragStart = { start ->
                                            val pts = listOf(
                                                Offset(cropQuad.topLeft.x * size.width, cropQuad.topLeft.y * size.height),
                                                Offset(cropQuad.topRight.x * size.width, cropQuad.topRight.y * size.height),
                                                Offset(cropQuad.bottomRight.x * size.width, cropQuad.bottomRight.y * size.height),
                                                Offset(cropQuad.bottomLeft.x * size.width, cropQuad.bottomLeft.y * size.height)
                                            )
                                            activeCornerIdx = pts.indices.minByOrNull { i ->
                                                hypot((pts[i].x - start.x).toDouble(), (pts[i].y - start.y).toDouble())
                                            } ?: -1
                                        },
                                        onDragEnd = { activeCornerIdx = -1 },
                                        onDrag = { change, _ ->
                                            change.consume()
                                            val nx = (change.position.x / size.width.coerceAtLeast(1)).coerceIn(0.01f, 0.99f)
                                            val ny = (change.position.y / size.height.coerceAtLeast(1)).coerceIn(0.01f, 0.99f)
                                            val pt = NormalizedPoint(nx, ny)
                                            cropQuad = when (activeCornerIdx) {
                                                0 -> cropQuad.copy(topLeft = pt)
                                                1 -> cropQuad.copy(topRight = pt)
                                                2 -> cropQuad.copy(bottomRight = pt)
                                                3 -> cropQuad.copy(bottomLeft = pt)
                                                else -> cropQuad
                                            }
                                        }
                                    )
                                }
                        ) {
                            val tl = Offset(cropQuad.topLeft.x * size.width, cropQuad.topLeft.y * size.height)
                            val tr = Offset(cropQuad.topRight.x * size.width, cropQuad.topRight.y * size.height)
                            val br = Offset(cropQuad.bottomRight.x * size.width, cropQuad.bottomRight.y * size.height)
                            val bl = Offset(cropQuad.bottomLeft.x * size.width, cropQuad.bottomLeft.y * size.height)

                            val path = Path().apply {
                                moveTo(tl.x, tl.y)
                                lineTo(tr.x, tr.y)
                                lineTo(br.x, br.y)
                                lineTo(bl.x, bl.y)
                                close()
                            }
                            drawPath(path, color = EmberCore.copy(alpha = 0.16f))
                            drawPath(path, color = AmberGlow, style = Stroke(width = 6f))
                            listOf(tl, tr, br, bl).forEach { corner ->
                                drawCircle(color = Color.White, radius = 22f, center = corner)
                                drawCircle(color = EmberCore, radius = 14f, center = corner)
                            }
                        }
                    }

                    // Interactive Clean Up Blemish Eraser Canvas
                    if (toolMode == EditorToolMode.CLEANUP) {
                        Canvas(
                            modifier = Modifier
                                .fillMaxSize()
                                .pointerInput(Unit) {
                                    detectDragGestures { change, _ ->
                                        change.consume()
                                        eraserStrokes.add(
                                            Offset(
                                                (change.position.x / size.width.coerceAtLeast(1)).coerceIn(0f, 1f),
                                                (change.position.y / size.height.coerceAtLeast(1)).coerceIn(0f, 1f)
                                            )
                                        )
                                    }
                                }
                        ) {
                            eraserStrokes.forEach { norm ->
                                drawCircle(
                                    color = Color.White,
                                    radius = 28f,
                                    center = Offset(norm.x * size.width, norm.y * size.height)
                                )
                            }
                        }
                    }
                }
            }

            // Contextual Commit Bar for Crop or Clean Up
            if (toolMode == EditorToolMode.CROP) {
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Button(
                        onClick = {
                            viewModel.applyQuadCrop(activePage, cropQuad)
                            toolMode = EditorToolMode.PREVIEW
                        },
                        shape = RoundedCornerShape(999.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = EmberCore, contentColor = Color.White)
                    ) { Text("Apply Perspective Crop") }

                    Button(
                        onClick = { cropQuad = QuadPoints() },
                        shape = RoundedCornerShape(999.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = ObsidianInk, contentColor = Color.White)
                    ) { Text("Reset Corners") }
                }
            } else if (toolMode == EditorToolMode.CLEANUP) {
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Button(
                        onClick = {
                            if (previewBitmap != null && eraserStrokes.isNotEmpty()) {
                                val mutable = previewBitmap.copy(Bitmap.Config.ARGB_8888, true)
                                val canvas = AndroidCanvas(mutable)
                                val paint = AndroidPaint(AndroidPaint.ANTI_ALIAS_FLAG).apply {
                                    color = AndroidColor.WHITE
                                    style = AndroidPaint.Style.FILL
                                }
                                val radiusPx = (mutable.width * 0.032f).coerceAtLeast(12f)
                                eraserStrokes.forEach { norm ->
                                    canvas.drawCircle(norm.x * mutable.width, norm.y * mutable.height, radiusPx, paint)
                                }
                                viewModel.saveCleanedPage(activePage, mutable)
                                eraserStrokes.clear()
                                toolMode = EditorToolMode.PREVIEW
                            }
                        },
                        shape = RoundedCornerShape(999.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = EmberCore, contentColor = Color.White)
                    ) { Text("Save Clean Up") }

                    Button(
                        onClick = { eraserStrokes.clear() },
                        shape = RoundedCornerShape(999.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = ObsidianInk, contentColor = Color.White)
                    ) { Text("Clear Strokes") }
                }
            }

            // Multi-Page Selector & Reorder Strip
            if (pages.size > 1) {
                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(pages.indices.toList()) { idx ->
                        val active = idx == activePageIndex
                        Surface(
                            onClick = { activePageIndex = idx },
                            shape = RoundedCornerShape(999.dp),
                            color = if (active) ObsidianInk else MaterialTheme.colorScheme.surface
                        ) {
                            Text(
                                text = "Page ${idx + 1}",
                                color = if (active) Color.White else MaterialTheme.colorScheme.onSurface,
                                fontSize = 12.sp,
                                modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp)
                            )
                        }
                    }
                }
            }

            // 11 OpenCV Non-Destructive Enhancement Filters + Apply to All
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text("Scan Enhancement Filters (11)", style = MaterialTheme.typography.titleMedium)
                if (pages.size > 1) {
                    Text(
                        text = "Apply to all",
                        style = MaterialTheme.typography.labelMedium,
                        color = EmberCore,
                        modifier = Modifier.padding(4.dp)
                    )
                }
            }
            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                items(FilterPreset.entries) { preset ->
                    val active = activePage.filterPreset == preset.name
                    Surface(
                        onClick = { viewModel.applyFilter(activePage, preset) },
                        shape = RoundedCornerShape(16.dp),
                        color = if (active) EmberCore else MaterialTheme.colorScheme.surface
                    ) {
                        Text(
                            text = preset.displayName,
                            color = if (active) Color.White else MaterialTheme.colorScheme.onSurface,
                            fontSize = 12.sp,
                            modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp)
                        )
                    }
                }
            }

            // Manual Brightness, Contrast & Sharpness Sliders
            Surface(shape = RoundedCornerShape(24.dp), color = MaterialTheme.colorScheme.surface) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("Manual Non-Destructive Adjustments", style = MaterialTheme.typography.titleMedium)
                    Text("Brightness: $brightness", style = MaterialTheme.typography.labelMedium)
                    Slider(
                        value = brightness.toFloat(),
                        onValueChange = { brightness = it.toInt() },
                        onValueChangeFinished = {
                            viewModel.applyAdjustments(
                                activePage,
                                ImageAdjustments(brightness = brightness, contrast = contrast, sharpness = sharpness)
                            )
                        },
                        valueRange = -80f..80f
                    )
                    Text("Contrast: $contrast", style = MaterialTheme.typography.labelMedium)
                    Slider(
                        value = contrast.toFloat(),
                        onValueChange = { contrast = it.toInt() },
                        onValueChangeFinished = {
                            viewModel.applyAdjustments(
                                activePage,
                                ImageAdjustments(brightness = brightness, contrast = contrast, sharpness = sharpness)
                            )
                        },
                        valueRange = -80f..80f
                    )
                    Text("Sharpness: $sharpness", style = MaterialTheme.typography.labelMedium)
                    Slider(
                        value = sharpness.toFloat(),
                        onValueChange = { sharpness = it.toInt() },
                        onValueChangeFinished = {
                            viewModel.applyAdjustments(
                                activePage,
                                ImageAdjustments(brightness = brightness, contrast = contrast, sharpness = sharpness)
                            )
                        },
                        valueRange = 0f..100f
                    )
                }
            }

            // On-Device ML Kit OCR Output
            Surface(shape = RoundedCornerShape(24.dp), color = MaterialTheme.colorScheme.surface) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("Extracted OCR Text", style = MaterialTheme.typography.titleMedium)
                        Text(
                            text = "On-device ML Kit",
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                    Text(
                        text = activePage.ocrText.ifBlank { "No text detected on this page yet." },
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurface
                    )
                }
            }
        }
    }
}
