package com.lumistack.app.ui.screens

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.HelpOutline
import androidx.compose.material.icons.filled.ArrowDownward
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material.icons.filled.Cancel
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.FolderOpen
import androidx.compose.material.icons.filled.PhotoLibrary
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.SortByAlpha
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.lumistack.app.engine.AlignmentModel
import com.lumistack.app.engine.AppMode
import com.lumistack.app.engine.FocusAlgorithm
import com.lumistack.app.engine.FocusStackOptions
import com.lumistack.app.engine.HdrMergeOptions
import com.lumistack.app.engine.LoadedFrameItem
import com.lumistack.app.engine.ProgressEvent
import com.lumistack.app.engine.QualityMode
import com.lumistack.app.ui.theme.LocalLumiColors
import kotlin.math.roundToInt

@Composable
fun WorkspaceScreen(
    mode: AppMode,
    frames: List<LoadedFrameItem>,
    loadingThumbs: Boolean,
    processing: Boolean,
    progress: ProgressEvent?,
    errorMsg: String?,
    focusOptions: FocusStackOptions,
    hdrOptions: HdrMergeOptions,
    autoSortByName: Boolean,
    onAddUris: (List<Uri>) -> Unit,
    onRemoveFrame: (String) -> Unit,
    onMoveFrame: (Int, Int) -> Unit,
    onClearAll: () -> Unit,
    onSortByName: () -> Unit,
    onToggleAutoSortByName: (Boolean) -> Unit,
    onChangeFocusOptions: (FocusStackOptions) -> Unit,
    onChangeHdrOptions: (HdrMergeOptions) -> Unit,
    onRun: () -> Unit,
    onCancel: () -> Unit,
) {
    val c = LocalLumiColors.current
    var openHelpKey by remember { mutableStateOf<String?>(null) }
    fun toggleHelp(key: String) {
        openHelpKey = if (openHelpKey == key) null else key
    }

    val galleryLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.PickMultipleVisualMedia(maxItems = 50),
    ) { uris ->
        if (uris.isNotEmpty()) onAddUris(uris)
    }

    val filesLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenMultipleDocuments(),
    ) { uris ->
        if (uris.isNotEmpty()) onAddUris(uris)
    }

    val totalBytes = frames.sumOf { it.sizeBytes }
    val validCount = frames.count { it.error == null }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        // Upload & Frame List Card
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
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    if (mode == AppMode.FOCUS) "Кадры фокусировки" else "Кадры экспозиции (EV)",
                    color = c.text,
                    fontWeight = FontWeight.Bold,
                    fontSize = 15.sp,
                )
                if (frames.isNotEmpty()) {
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        if (mode == AppMode.FOCUS && frames.size > 1) {
                            OutlinedButton(
                                onClick = onSortByName,
                                enabled = !processing,
                                shape = RoundedCornerShape(8.dp),
                                contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                            ) {
                                Icon(Icons.Default.SortByAlpha, contentDescription = null, modifier = Modifier.size(14.dp))
                                Spacer(Modifier.size(4.dp))
                                Text("По имени", fontSize = 12.sp)
                            }
                        }
                        OutlinedButton(
                            onClick = onClearAll,
                            enabled = !processing,
                            shape = RoundedCornerShape(8.dp),
                            contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                        ) {
                            Icon(Icons.Default.Delete, contentDescription = null, tint = c.danger, modifier = Modifier.size(14.dp))
                            Spacer(Modifier.size(4.dp))
                            Text("Очистить", color = c.danger, fontSize = 12.sp)
                        }
                    }
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Button(
                    onClick = {
                        galleryLauncher.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                    },
                    enabled = !processing,
                    modifier = Modifier.weight(1f),
                    colors = ButtonDefaults.buttonColors(containerColor = c.accent, contentColor = Color.White),
                    shape = RoundedCornerShape(10.dp),
                ) {
                    Icon(Icons.Default.PhotoLibrary, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.size(6.dp))
                    Text("Из галереи", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                }
                OutlinedButton(
                    onClick = {
                        filesLauncher.launch(arrayOf("image/*", "application/octet-stream"))
                    },
                    enabled = !processing,
                    modifier = Modifier.weight(1f),
                    shape = RoundedCornerShape(10.dp),
                ) {
                    Icon(Icons.Default.FolderOpen, contentDescription = null, tint = c.text, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.size(6.dp))
                    Text("Файлы / DNG", color = c.text, fontSize = 13.sp)
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    "Кадров: $validCount / ${frames.size}" + if (loadingThumbs) " (превью…)" else "",
                    color = c.muted,
                    fontSize = 12.sp,
                )
                Text(
                    "Размер: ${String.format("%.1f", totalBytes / (1024.0 * 1024.0))} МБ",
                    color = c.muted,
                    fontSize = 12.sp,
                )
            }

            if (frames.isEmpty()) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(c.surface2)
                        .border(1.dp, c.border, RoundedCornerShape(10.dp))
                        .padding(18.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        if (mode == AppMode.FOCUS) {
                            "Добавьте от 2 до 30+ фотографий серии Focus Bracketing (JPEG, PNG, HEIC, DNG)."
                        } else {
                            "Добавьте от 2 до 9 фотографий с разной экспозицией (например -2, 0, +2 EV)."
                        },
                        color = c.muted,
                        fontSize = 12.5.sp,
                    )
                }
            } else {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    frames.forEachIndexed { idx, item ->
                        FrameRow(
                            index = idx,
                            total = frames.size,
                            item = item,
                            showEv = mode == AppMode.HDR,
                            disabled = processing,
                            onMoveUp = { onMoveFrame(idx, -1) },
                            onMoveDown = { onMoveFrame(idx, 1) },
                            onRemove = { onRemoveFrame(item.id) },
                        )
                    }
                }
            }
        }

        // Settings Card
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(14.dp))
                .background(c.surface)
                .border(1.dp, c.border, RoundedCornerShape(14.dp))
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text("Параметры обработки", color = c.text, fontWeight = FontWeight.Bold, fontSize = 15.sp)

            if (mode == AppMode.FOCUS) {
                ToggleRow(
                    label = "Автосортировка по имени (0–9)",
                    checked = autoSortByName,
                    disabled = processing,
                    onCheckedChange = onToggleAutoSortByName,
                )

                // Focus Algorithm
                FieldLabelWithHelp("Алгоритм слияния", openHelpKey == "focus-alg") { toggleHelp("focus-alg") }
                SegmentedRow(
                    items = listOf(
                        FocusAlgorithm.PYRAMID to "Пирамида (PMax)",
                        FocusAlgorithm.DMAP to "Карта резкости (DMap)",
                    ),
                    selected = focusOptions.algorithm,
                    disabled = processing,
                    onSelect = { onChangeFocusOptions(focusOptions.copy(algorithm = it)) },
                )
                if (openHelpKey == "focus-alg") {
                    ModeGuideCard {
                        if (focusOptions.algorithm == FocusAlgorithm.PYRAMID) {
                            GuideItem(
                                title = "Пирамида (PMax) — быстрее (1 проход)",
                                body = "Для чего: макросъёмка насекомых, тонкие волоски, щетинки, усики и сложные текстуры без ореолов.\nСкорость: в 1.5–2 раза быстрее карты резкости; нативный OpenCV C++ использует все ядра CPU.",
                            )
                        } else {
                            GuideItem(
                                title = "Карта резкости (DMap) — чище гладкий фон (2 прохода)",
                                body = "Для чего: предметная съёмка и объекты на ровном размытом фоне (боке), где важно подавить шум между плоскостями фокуса.\nСкорость: медленнее (2 прохода + фильтр согласованности).",
                            )
                        }
                    }
                }

                // Alignment
                FieldLabelWithHelp("Выравнивание и Focus Breathing", openHelpKey == "focus-align") { toggleHelp("focus-align") }
                SegmentedRow(
                    items = listOf(
                        AlignmentModel.AFFINE to "Авто (Affine)",
                        AlignmentModel.HOMOGRAPHY to "Перспектива",
                        AlignmentModel.NONE to "Выкл",
                    ),
                    selected = focusOptions.alignment,
                    disabled = processing,
                    onSelect = { onChangeFocusOptions(focusOptions.copy(alignment = it)) },
                )
                if (openHelpKey == "focus-align") {
                    ModeGuideCard {
                        when (focusOptions.alignment) {
                            AlignmentModel.AFFINE -> GuideItem(
                                "Авто (Affine) — универсальный",
                                "Для съёмки с рук, макрорельс и объективов с Focus Breathing (сдвиг, поворот, масштаб).",
                            )
                            AlignmentModel.HOMOGRAPHY -> GuideItem(
                                "Перспектива — при наклоне камеры",
                                "Для серий с рук под углом, где есть перспективные искажения. Чуть медленнее Affine.",
                            )
                            AlignmentModel.NONE -> GuideItem(
                                "Выкл — максимальная скорость",
                                "При жёсткой фиксации на штативе без Focus Breathing — пропускает геометрический расчёт и варпинг.",
                            )
                        }
                    }
                }

                // Resolution
                FieldLabelWithHelp("Режим разрешения", openHelpKey == "focus-quality") { toggleHelp("focus-quality") }
                SegmentedRow(
                    items = listOf(
                        QualityMode.FULL to "Полное качество",
                        QualityMode.PREVIEW to "Предпросмотр (1600px)",
                    ),
                    selected = focusOptions.quality,
                    disabled = processing,
                    onSelect = { onChangeFocusOptions(focusOptions.copy(quality = it)) },
                )
                if (openHelpKey == "focus-quality") {
                    ModeGuideCard {
                        if (focusOptions.quality == QualityMode.FULL) {
                            GuideItem("Полное качество", "Финальный результат в полном разрешении без сжатия для 16-bit TIFF / PNG / JPEG.")
                        } else {
                            GuideItem("Предпросмотр (1600px)", "В 4–10 раз быстрее — удобно для быстрой проверки серии перед финалом.")
                        }
                    }
                }
            } else {
                // HDR Options
                ToggleRow(
                    label = "Автосортировка по экспозиции (EV)",
                    checked = hdrOptions.autoSortByEv,
                    disabled = processing,
                    onCheckedChange = { onChangeHdrOptions(hdrOptions.copy(autoSortByEv = it)) },
                )

                ToggleRowWithHelp(
                    label = "Выравнивание кадров (Ward MTB)",
                    checked = hdrOptions.align,
                    disabled = processing,
                    helpOpen = openHelpKey == "hdr-align",
                    onToggleHelp = { toggleHelp("hdr-align") },
                    onCheckedChange = { onChangeHdrOptions(hdrOptions.copy(align = it)) },
                )
                if (openHelpKey == "hdr-align") {
                    ModeGuideCard {
                        GuideItem("Ward MTB", "Совмещает кадры разной яркости при съёмке с рук. На штативе можно выключить для ускорения.")
                    }
                }

                ToggleRowWithHelp(
                    label = "Подавление двоения (Ghost Removal)",
                    checked = hdrOptions.ghostRemoval,
                    disabled = processing,
                    helpOpen = openHelpKey == "hdr-ghost",
                    onToggleHelp = { toggleHelp("hdr-ghost") },
                    onCheckedChange = { onChangeHdrOptions(hdrOptions.copy(ghostRemoval = it)) },
                )
                if (openHelpKey == "hdr-ghost") {
                    ModeGuideCard {
                        GuideItem("Ghost Removal", "Убирает «призраков» от движущихся людей, веток и штор. На статичной сцене можно выключить.")
                    }
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text("Вытягивание деталей и ДД", color = c.muted, fontSize = 12.5.sp)
                        HelpIconButton(openHelpKey == "hdr-tone") { toggleHelp("hdr-tone") }
                    }
                    Text("${(hdrOptions.toneStrength * 100).roundToInt()}%", color = c.text, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
                }
                Slider(
                    value = hdrOptions.toneStrength,
                    onValueChange = { onChangeHdrOptions(hdrOptions.copy(toneStrength = it)) },
                    valueRange = 0f..1f,
                    enabled = !processing,
                    colors = SliderDefaults.colors(thumbColor = c.accent, activeTrackColor = c.accent),
                )
                if (openHelpKey == "hdr-tone") {
                    ModeGuideCard {
                        GuideItem(
                            "32-bit Linear HDR + Bilateral Tone Mapping",
                            "Для интерьеров с яркими окнами и лампами: выравнивает свет и тени без пересветов и ореолов (аналог Lightroom HDR).",
                        )
                    }
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text("Насыщенность", color = c.muted, fontSize = 12.5.sp)
                    Text("${(hdrOptions.saturation * 100).roundToInt()}%", color = c.text, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
                }
                Slider(
                    value = hdrOptions.saturation,
                    onValueChange = { onChangeHdrOptions(hdrOptions.copy(saturation = it)) },
                    valueRange = 0.8f..1.45f,
                    enabled = !processing,
                    colors = SliderDefaults.colors(thumbColor = c.accent, activeTrackColor = c.accent),
                )

                FieldLabelWithHelp("Режим разрешения", openHelpKey == "hdr-quality") { toggleHelp("hdr-quality") }
                SegmentedRow(
                    items = listOf(
                        QualityMode.FULL to "Полное качество",
                        QualityMode.PREVIEW to "Предпросмотр (1600px)",
                    ),
                    selected = hdrOptions.quality,
                    disabled = processing,
                    onSelect = { onChangeHdrOptions(hdrOptions.copy(quality = it)) },
                )
                if (openHelpKey == "hdr-quality") {
                    ModeGuideCard {
                        if (hdrOptions.quality == QualityMode.FULL) {
                            GuideItem("Полное качество", "Финальный экспорт в 16-bit TIFF / PNG / JPEG без потери разрешения.")
                        } else {
                            GuideItem("Предпросмотр (1600px)", "Быстрый подбор ползунков тонов и насыщенности перед финальной сборкой.")
                        }
                    }
                }
            }

            if (processing && progress != null) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(c.surface2)
                        .border(1.dp, c.border, RoundedCornerShape(10.dp))
                        .padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(progress.stage, color = c.text, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
                        Text("${progress.percent}%", color = c.accent, fontSize = 12.5.sp, fontWeight = FontWeight.Bold)
                    }
                    LinearProgressIndicator(
                        progress = { (progress.percent / 100f).coerceIn(0f, 1f) },
                        modifier = Modifier.fillMaxWidth().height(6.dp).clip(RoundedCornerShape(999.dp)),
                        color = c.accent,
                        trackColor = c.border,
                    )
                    if (!progress.detail.isNullOrEmpty()) {
                        Text(progress.detail, color = c.muted, fontSize = 11.5.sp)
                    }
                }
            }

            if (!errorMsg.isNullOrEmpty()) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(c.danger.copy(alpha = 0.12f))
                        .border(1.dp, c.danger.copy(alpha = 0.45f), RoundedCornerShape(10.dp))
                        .padding(10.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.Default.Warning, contentDescription = null, tint = c.danger, modifier = Modifier.size(16.dp))
                    Text(errorMsg, color = c.danger, fontSize = 12.sp)
                }
            }

            if (!processing) {
                Button(
                    onClick = onRun,
                    enabled = validCount >= 2 && !loadingThumbs,
                    modifier = Modifier.fillMaxWidth().height(48.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = c.accent, contentColor = Color.White),
                    shape = RoundedCornerShape(10.dp),
                ) {
                    Icon(Icons.Default.PlayArrow, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.size(6.dp))
                    Text(
                        if (mode == AppMode.FOCUS) "Объединить Focus Stack ($validCount)" else "Собрать HDR ($validCount)",
                        fontWeight = FontWeight.Bold,
                        fontSize = 14.sp,
                    )
                }
            } else {
                Button(
                    onClick = onCancel,
                    modifier = Modifier.fillMaxWidth().height(48.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = c.danger, contentColor = Color.White),
                    shape = RoundedCornerShape(10.dp),
                ) {
                    Icon(Icons.Default.Cancel, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.size(6.dp))
                    Text("Отменить обработку", fontWeight = FontWeight.Bold, fontSize = 14.sp)
                }
            }
        }
        Spacer(Modifier.height(12.dp))
    }
}

@Composable
private fun FrameRow(
    index: Int,
    total: Int,
    item: LoadedFrameItem,
    showEv: Boolean,
    disabled: Boolean,
    onMoveUp: () -> Unit,
    onMoveDown: () -> Unit,
    onRemove: () -> Unit,
) {
    val c = LocalLumiColors.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(c.surface2)
            .border(1.dp, if (item.error != null) c.danger else c.border, RoundedCornerShape(10.dp))
            .padding(8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Box(
            modifier = Modifier
                .size(50.dp)
                .clip(RoundedCornerShape(8.dp))
                .background(c.bg),
            contentAlignment = Alignment.Center,
        ) {
            if (item.thumbnail != null) {
                Image(
                    bitmap = item.thumbnail.asImageBitmap(),
                    contentDescription = item.fileName,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize(),
                )
            } else {
                Text("…", color = c.muted, fontSize = 12.sp)
            }
        }

        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                "#${index + 1} ${item.fileName}",
                color = c.text,
                fontSize = 12.5.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (item.error != null) {
                Text(item.error, color = c.danger, fontSize = 11.sp, maxLines = 2)
            } else {
                val res = if (item.width != null && item.height != null) "${item.width}×${item.height}" else "…"
                val mb = String.format("%.1f МБ", item.sizeBytes / (1024.0 * 1024.0))
                val evTxt = if (showEv && item.exif.computedEv != null) {
                    " · EV ${String.format("%.1f", item.exif.computedEv)}"
                } else ""
                Text("${item.format} · $res · $mb$evTxt", color = c.muted, fontSize = 11.sp)
            }
        }

        Row(verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = onMoveUp, enabled = !disabled && index > 0, modifier = Modifier.size(30.dp)) {
                Icon(Icons.Default.ArrowUpward, contentDescription = "Вверх", tint = c.muted, modifier = Modifier.size(16.dp))
            }
            IconButton(onClick = onMoveDown, enabled = !disabled && index < total - 1, modifier = Modifier.size(30.dp)) {
                Icon(Icons.Default.ArrowDownward, contentDescription = "Вниз", tint = c.muted, modifier = Modifier.size(16.dp))
            }
            IconButton(onClick = onRemove, enabled = !disabled, modifier = Modifier.size(30.dp)) {
                Icon(Icons.Default.Delete, contentDescription = "Удалить", tint = c.danger, modifier = Modifier.size(16.dp))
            }
        }
    }
}

@Composable
private fun FieldLabelWithHelp(label: String, helpOpen: Boolean, onToggleHelp: () -> Unit) {
    val c = LocalLumiColors.current
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, color = c.muted, fontSize = 12.5.sp, fontWeight = FontWeight.Medium)
        HelpIconButton(helpOpen, onToggleHelp)
    }
}

@Composable
private fun HelpIconButton(active: Boolean, onClick: () -> Unit) {
    val c = LocalLumiColors.current
    Box(
        modifier = Modifier
            .size(22.dp)
            .clip(CircleShape)
            .background(if (active) c.accent.copy(alpha = 0.14f) else Color.Transparent)
            .border(1.dp, if (active) c.accent else c.border, CircleShape)
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            Icons.AutoMirrored.Filled.HelpOutline,
            contentDescription = "Пояснение",
            tint = if (active) c.accent else c.muted,
            modifier = Modifier.size(14.dp),
        )
    }
}

@Composable
private fun <T> SegmentedRow(
    items: List<Pair<T, String>>,
    selected: T,
    disabled: Boolean,
    onSelect: (T) -> Unit,
) {
    val c = LocalLumiColors.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(c.surface2)
            .border(1.dp, c.border, RoundedCornerShape(10.dp))
            .padding(3.dp),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        items.forEach { (value, label) ->
            val active = value == selected
            Box(
                modifier = Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(8.dp))
                    .background(if (active) c.accent else Color.Transparent)
                    .clickable(enabled = !disabled) { onSelect(value) }
                    .padding(vertical = 8.dp, horizontal = 6.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    label,
                    color = if (active) Color.White else c.text,
                    fontSize = 12.sp,
                    fontWeight = if (active) FontWeight.Bold else FontWeight.Medium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

@Composable
private fun ToggleRow(
    label: String,
    checked: Boolean,
    disabled: Boolean,
    onCheckedChange: (Boolean) -> Unit,
) {
    val c = LocalLumiColors.current
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, color = c.text, fontSize = 13.sp, modifier = Modifier.weight(1f))
        Switch(
            checked = checked,
            onCheckedChange = onCheckedChange,
            enabled = !disabled,
            colors = SwitchDefaults.colors(checkedThumbColor = Color.White, checkedTrackColor = c.accent),
        )
    }
}

@Composable
private fun ToggleRowWithHelp(
    label: String,
    checked: Boolean,
    disabled: Boolean,
    helpOpen: Boolean,
    onToggleHelp: () -> Unit,
    onCheckedChange: (Boolean) -> Unit,
) {
    val c = LocalLumiColors.current
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            modifier = Modifier.weight(1f),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(label, color = c.text, fontSize = 13.sp)
            HelpIconButton(helpOpen, onToggleHelp)
        }
        Switch(
            checked = checked,
            onCheckedChange = onCheckedChange,
            enabled = !disabled,
            colors = SwitchDefaults.colors(checkedThumbColor = Color.White, checkedTrackColor = c.accent),
        )
    }
}

@Composable
private fun ModeGuideCard(content: @Composable () -> Unit) {
    val c = LocalLumiColors.current
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(c.surface2)
            .border(1.dp, c.border, RoundedCornerShape(10.dp))
            .padding(10.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        content()
    }
}

@Composable
private fun GuideItem(title: String, body: String) {
    val c = LocalLumiColors.current
    Text(title, color = c.text, fontSize = 12.5.sp, fontWeight = FontWeight.Bold)
    Text(body, color = c.muted, fontSize = 12.sp, lineHeight = 16.5.sp)
}
