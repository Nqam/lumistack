package com.lumistack.app.ui.screens

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.Fullscreen
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.ZoomIn
import androidx.compose.material.icons.filled.ZoomOut
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.lumistack.app.engine.AppMode
import com.lumistack.app.engine.ExportFormat
import com.lumistack.app.engine.ExporterEngine
import com.lumistack.app.engine.StackResult
import com.lumistack.app.ui.theme.LocalLumiColors
import kotlin.math.roundToInt

private enum class ResultTab(val label: String) {
    RESULT("Результат"),
    SPLIT("До / После"),
    ORIGINAL("Оригинал"),
    FOCUSMAP("Карта фокуса"),
}

private fun downscaleForDisplay(src: android.graphics.Bitmap, maxDim: Int = 2560): android.graphics.Bitmap {
    val maxSide = maxOf(src.width, src.height)
    if (maxSide <= maxDim) return src
    val scale = maxDim.toFloat() / maxSide.toFloat()
    val w = (src.width * scale).roundToInt().coerceAtLeast(1)
    val h = (src.height * scale).roundToInt().coerceAtLeast(1)
    return android.graphics.Bitmap.createScaledBitmap(src, w, h, true)
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ResultScreen(
    mode: AppMode,
    result: StackResult,
    sourceFileNames: List<String>,
    defaultExportFormat: ExportFormat = ExportFormat.JPEG,
    defaultJpegQuality: Int = 96,
    exportBusy: Boolean,
    saveFeedback: String?,
    onSaveGallery: (ExportFormat, Int) -> Unit,
    onShare: (ExportFormat, Int) -> Unit,
    onReprocess: () -> Unit,
    onBackToSources: () -> Unit,
) {
    val c = LocalLumiColors.current
    var tab by remember { mutableStateOf(ResultTab.RESULT) }
    var splitFraction by remember { mutableFloatStateOf(0.5f) }
    var zoom by remember { mutableFloatStateOf(1f) }
    var panX by remember { mutableFloatStateOf(0f) }
    var panY by remember { mutableFloatStateOf(0f) }

    var exportFormat by remember(defaultExportFormat) { mutableStateOf(defaultExportFormat) }
    var jpegQuality by remember(defaultJpegQuality) { mutableIntStateOf(defaultJpegQuality) }

    val resImg = remember(result) { downscaleForDisplay(result.resultBitmap, 2560).asImageBitmap() }
    val origImg = remember(result) { downscaleForDisplay(result.referenceBitmap, 2560).asImageBitmap() }
    val fmapImg = remember(result) { result.focusMapBitmap?.let { downscaleForDisplay(it, 2560).asImageBitmap() } }

    val tabs = buildList {
        add(ResultTab.RESULT)
        add(ResultTab.SPLIT)
        add(ResultTab.ORIGINAL)
        if (fmapImg != null) add(ResultTab.FOCUSMAP)
    }

    val mp = String.format("%.1f", (result.width.toLong() * result.height) / 1e6)
    val baseName = ExporterEngine.buildOutputBaseName(sourceFileNames, mode)
    val previewExt = when (exportFormat) {
        ExportFormat.TIFF16 -> "_16bit.tiff"
        ExportFormat.PNG -> ".png"
        ExportFormat.JPEG -> ".jpg"
    }
    val aspect = (result.width.toFloat() / result.height.coerceAtLeast(1)).coerceIn(0.45f, 2.2f)

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        // Tabs
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(10.dp))
                .background(c.surface)
                .border(1.dp, c.border, RoundedCornerShape(10.dp))
                .padding(4.dp),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            tabs.forEach { t ->
                val active = t == tab
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .clip(RoundedCornerShape(8.dp))
                        .background(if (active) c.accent else Color.Transparent)
                        .clickable { tab = t }
                        .padding(vertical = 8.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(t.label, color = if (active) Color.White else c.text, fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold)
                }
            }
        }

        // Interactive Viewer
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .aspectRatio(aspect)
                .clip(RoundedCornerShape(14.dp))
                .background(Color.Black)
                .border(1.dp, c.border, RoundedCornerShape(14.dp))
                .clipToBounds()
                .pointerInput(tab) {
                    if (tab == ResultTab.SPLIT) {
                        detectHorizontalDragGestures { change, _ ->
                            change.consume()
                            splitFraction = (change.position.x / size.width.toFloat()).coerceIn(0.02f, 0.98f)
                        }
                    } else {
                        detectTransformGestures { _, pan, gestureZoom, _ ->
                            val newZoom = (zoom * gestureZoom).coerceIn(1f, 6f)
                            zoom = newZoom
                            if (newZoom > 1.02f) {
                                panX += pan.x
                                panY += pan.y
                            } else {
                                panX = 0f
                                panY = 0f
                            }
                        }
                    }
                },
        ) {
            if (tab == ResultTab.SPLIT) {
                Canvas(modifier = Modifier.fillMaxSize()) {
                    val dstSize = IntSize(size.width.roundToInt(), size.height.roundToInt())
                    drawImage(origImg, dstSize = dstSize)
                    val cutX = size.width * splitFraction
                    clipRect(left = cutX, top = 0f, right = size.width, bottom = size.height) {
                        drawImage(resImg, dstSize = dstSize)
                    }
                    drawLine(
                        color = Color.White,
                        start = Offset(cutX, 0f),
                        end = Offset(cutX, size.height),
                        strokeWidth = 3f,
                    )
                }
            } else {
                val activeImg = when (tab) {
                    ResultTab.ORIGINAL -> origImg
                    ResultTab.FOCUSMAP -> fmapImg ?: resImg
                    else -> resImg
                }
                Image(
                    bitmap = activeImg,
                    contentDescription = "Результат",
                    contentScale = ContentScale.Fit,
                    modifier = Modifier
                        .fillMaxSize()
                        .graphicsLayer(
                            scaleX = zoom,
                            scaleY = zoom,
                            translationX = panX,
                            translationY = panY,
                        ),
                )
            }

            if (tab != ResultTab.SPLIT) {
                Row(
                    modifier = Modifier
                        .align(Alignment.BottomEnd)
                        .padding(8.dp)
                        .clip(RoundedCornerShape(8.dp))
                        .background(Color.Black.copy(alpha = 0.6f)),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    IconButton(
                        onClick = {
                            zoom = (zoom - 0.5f).coerceAtLeast(1f)
                            if (zoom <= 1.02f) {
                                panX = 0f; panY = 0f
                            }
                        },
                        modifier = Modifier.size(32.dp),
                    ) {
                        Icon(Icons.Default.ZoomOut, contentDescription = "Отдалить", tint = Color.White, modifier = Modifier.size(16.dp))
                    }
                    Text("${String.format("%.1f", zoom)}×", color = Color.White, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                    IconButton(
                        onClick = { zoom = (zoom + 0.5f).coerceAtMost(6f) },
                        modifier = Modifier.size(32.dp),
                    ) {
                        Icon(Icons.Default.ZoomIn, contentDescription = "Приблизить", tint = Color.White, modifier = Modifier.size(16.dp))
                    }
                    IconButton(
                        onClick = { zoom = 1f; panX = 0f; panY = 0f },
                        modifier = Modifier.size(32.dp),
                    ) {
                        Icon(Icons.Default.Fullscreen, contentDescription = "Сброс", tint = Color.White, modifier = Modifier.size(16.dp))
                    }
                }
            }
        }

        // Metadata chips
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            PillBadge("${result.width}×${result.height} ($mp МП)", highlighted = true)
            PillBadge("${String.format("%.1f", result.elapsedMs / 1000.0)} с · ${result.cpuThreadsUsed} потоков", highlighted = false)
            if (result.cropInfo.croppedPercent > 0) {
                PillBadge("Обрезка ${result.cropInfo.croppedPercent}%", highlighted = false)
            }
            if (result.tiled) {
                PillBadge("Тайловый режим", highlighted = false)
            }
        }

        // Export Panel
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(14.dp))
                .background(c.surface)
                .border(1.dp, c.border, RoundedCornerShape(14.dp))
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text("Экспорт результата", color = c.text, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                Text("$baseName$previewExt", color = c.muted, fontSize = 11.5.sp)
            }

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(c.surface2)
                    .border(1.dp, c.border, RoundedCornerShape(10.dp))
                    .padding(3.dp),
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                listOf(
                    ExportFormat.JPEG to "JPEG",
                    ExportFormat.PNG to "PNG",
                    ExportFormat.TIFF16 to "16-bit TIFF",
                ).forEach { (fmt, label) ->
                    val active = exportFormat == fmt
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .clip(RoundedCornerShape(8.dp))
                            .background(if (active) c.accent else Color.Transparent)
                            .clickable(enabled = !exportBusy) { exportFormat = fmt }
                            .padding(vertical = 8.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(label, color = if (active) Color.White else c.text, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
            }

            if (exportFormat == ExportFormat.JPEG) {
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text("Качество JPEG", color = c.muted, fontSize = 12.5.sp)
                    Text("$jpegQuality%", color = c.text, fontSize = 12.5.sp, fontWeight = FontWeight.Bold)
                }
                Slider(
                    value = jpegQuality.toFloat(),
                    onValueChange = { jpegQuality = it.roundToInt() },
                    valueRange = 90f..100f,
                    steps = 9,
                    enabled = !exportBusy,
                    colors = SliderDefaults.colors(thumbColor = c.accent, activeTrackColor = c.accent),
                )
            }

            Button(
                onClick = { onSaveGallery(exportFormat, jpegQuality) },
                enabled = !exportBusy,
                modifier = Modifier.fillMaxWidth().height(46.dp),
                colors = ButtonDefaults.buttonColors(containerColor = c.accent, contentColor = Color.White),
                shape = RoundedCornerShape(10.dp),
            ) {
                Icon(Icons.Default.Download, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.size(6.dp))
                Text(if (exportBusy) "Сохранение…" else "Сохранить в галерею", fontWeight = FontWeight.Bold)
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                OutlinedButton(
                    onClick = { onShare(exportFormat, jpegQuality) },
                    enabled = !exportBusy,
                    modifier = Modifier.weight(1f),
                    shape = RoundedCornerShape(10.dp),
                ) {
                    Icon(Icons.Default.Share, contentDescription = null, tint = c.text, modifier = Modifier.size(15.dp))
                    Spacer(Modifier.size(4.dp))
                    Text("Поделиться", color = c.text, fontSize = 12.5.sp)
                }
                OutlinedButton(
                    onClick = onReprocess,
                    enabled = !exportBusy,
                    modifier = Modifier.weight(1f),
                    shape = RoundedCornerShape(10.dp),
                ) {
                    Icon(Icons.Default.Refresh, contentDescription = null, tint = c.text, modifier = Modifier.size(15.dp))
                    Spacer(Modifier.size(4.dp))
                    Text("Заново", color = c.text, fontSize = 12.5.sp)
                }
            }

            OutlinedButton(
                onClick = onBackToSources,
                enabled = !exportBusy,
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(10.dp),
            ) {
                Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = null, tint = c.text, modifier = Modifier.size(15.dp))
                Spacer(Modifier.size(6.dp))
                Text("К исходным фотографиям", color = c.text, fontSize = 13.sp)
            }

            if (!saveFeedback.isNullOrEmpty()) {
                Text(
                    saveFeedback,
                    color = c.success,
                    fontSize = 12.sp,
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(8.dp))
                        .background(c.surface2)
                        .padding(10.dp),
                )
            }
        }
        Spacer(Modifier.height(12.dp))
    }
}
