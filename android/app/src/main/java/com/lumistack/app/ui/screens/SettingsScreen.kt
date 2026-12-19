package com.lumistack.app.ui.screens

import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.OpenInNew
import androidx.compose.material.icons.filled.CleaningServices
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.lumistack.app.BuildConfig
import com.lumistack.app.LumiStackApp
import com.lumistack.app.engine.ExportFormat
import com.lumistack.app.engine.QualityMode
import com.lumistack.app.engine.UpdateChecker
import com.lumistack.app.engine.UpdateInfo
import com.lumistack.app.ui.theme.LocalLumiColors
import java.io.File
import kotlin.math.roundToInt

@Composable
fun SettingsScreen(
    darkTheme: Boolean,
    defaultQuality: QualityMode,
    defaultExportFormat: ExportFormat,
    defaultJpegQuality: Int,
    autoSortByName: Boolean,
    cpuThreadLimit: Int,
    autoCheckUpdates: Boolean,
    checkingUpdate: Boolean,
    updateInfo: UpdateInfo?,
    updateStatusText: String?,
    onSetDarkTheme: (Boolean) -> Unit,
    onSetDefaultQuality: (QualityMode) -> Unit,
    onSetDefaultExportFormat: (ExportFormat) -> Unit,
    onSetDefaultJpegQuality: (Int) -> Unit,
    onSetAutoSortByName: (Boolean) -> Unit,
    onSetCpuThreadLimit: (Int) -> Unit,
    onSetAutoCheckUpdates: (Boolean) -> Unit,
    onCheckUpdates: () -> Unit,
    onClearCache: () -> Long,
) {
    val c = LocalLumiColors.current
    val ctx = LocalContext.current

    val am = ctx.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
    val memInfo = ActivityManager.MemoryInfo()
    am?.getMemoryInfo(memInfo)
    val totalRamGb = if (memInfo.totalMem > 0) String.format("%.1f ГБ", memInfo.totalMem / (1024.0 * 1024.0 * 1024.0)) else "—"
    val availRamMb = if (memInfo.availMem > 0) "${memInfo.availMem / (1024L * 1024L)} МБ" else "—"
    val maxCores = Runtime.getRuntime().availableProcessors()

    var cacheBytes by remember {
        mutableLongStateOf(
            File(ctx.cacheDir, "exports").listFiles()?.sumOf { it.length() } ?: 0L
        )
    }
    var cacheNotice by remember { mutableStateOf<String?>(null) }

    fun openUrl(url: String) {
        try {
            ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (_: Throwable) {
            // ignore if no browser
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        // 1. Внешний вид
        SettingsCard(title = "Внешний вид") {
            Text("Тема оформления", color = c.muted, fontSize = 12.5.sp)
            SettingsSegmentedRow(
                items = listOf(true to "Тёмная", false to "Светлая"),
                selected = darkTheme,
                onSelect = onSetDarkTheme,
            )
        }

        // 2. Параметры обработки и экспорта по умолчанию
        SettingsCard(title = "Параметры по умолчанию") {
            Text("Разрешение обработки", color = c.muted, fontSize = 12.5.sp)
            SettingsSegmentedRow(
                items = listOf(
                    QualityMode.FULL to "Полное качество",
                    QualityMode.PREVIEW to "Предпросмотр (1600px)",
                ),
                selected = defaultQuality,
                onSelect = onSetDefaultQuality,
            )

            Text("Формат экспорта", color = c.muted, fontSize = 12.5.sp)
            SettingsSegmentedRow(
                items = listOf(
                    ExportFormat.JPEG to "JPEG",
                    ExportFormat.PNG to "PNG",
                    ExportFormat.TIFF16 to "16-bit TIFF",
                ),
                selected = defaultExportFormat,
                onSelect = onSetDefaultExportFormat,
            )

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text("Качество JPEG по умолчанию", color = c.muted, fontSize = 12.5.sp)
                Text("$defaultJpegQuality%", color = c.text, fontSize = 12.5.sp, fontWeight = FontWeight.Bold)
            }
            Slider(
                value = defaultJpegQuality.toFloat(),
                onValueChange = { onSetDefaultJpegQuality(it.roundToInt()) },
                valueRange = 90f..100f,
                steps = 9,
                colors = SliderDefaults.colors(thumbColor = c.accent, activeTrackColor = c.accent),
            )

            SettingsSwitchRow(
                label = "Автосортировка по имени (Focus Stacking)",
                checked = autoSortByName,
                onCheckedChange = onSetAutoSortByName,
            )

            Text("Потоки CPU для OpenCV (доступно: $maxCores)", color = c.muted, fontSize = 12.5.sp)
            SettingsSegmentedRow(
                items = listOf(
                    0 to "Авто",
                    2 to "2",
                    4 to "4",
                    maxCores to "Все ($maxCores)",
                ).distinctBy { it.first },
                selected = cpuThreadLimit,
                onSelect = onSetCpuThreadLimit,
            )

            HorizontalDivider(color = c.border)
            OutlinedButton(
                onClick = {
                    val freed = onClearCache()
                    cacheBytes = 0L
                    cacheNotice = "Очищено ${String.format("%.2f", freed / (1024.0 * 1024.0))} МБ"
                },
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(10.dp),
            ) {
                Icon(Icons.Default.CleaningServices, contentDescription = null, tint = c.text, modifier = Modifier.size(16.dp))
                Spacer(Modifier.size(6.dp))
                Text(
                    "Очистить кэш экспорта (${String.format("%.1f", cacheBytes / (1024.0 * 1024.0))} МБ)",
                    color = c.text,
                    fontSize = 12.5.sp,
                )
            }
            if (!cacheNotice.isNullOrEmpty()) {
                Text(cacheNotice!!, color = c.success, fontSize = 12.sp)
            }
        }

        // 3. Обновления приложения
        SettingsCard(title = "Обновления приложения") {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text("Установленная версия", color = c.muted, fontSize = 13.sp)
                Text("v${BuildConfig.VERSION_NAME}", color = c.text, fontSize = 13.sp, fontWeight = FontWeight.Bold)
            }

            SettingsSwitchRow(
                label = "Проверять обновления при запуске",
                checked = autoCheckUpdates,
                onCheckedChange = onSetAutoCheckUpdates,
            )

            Button(
                onClick = onCheckUpdates,
                enabled = !checkingUpdate,
                modifier = Modifier.fillMaxWidth(),
                colors = ButtonDefaults.buttonColors(containerColor = c.accent, contentColor = Color.White),
                shape = RoundedCornerShape(10.dp),
            ) {
                Icon(Icons.Default.Refresh, contentDescription = null, modifier = Modifier.size(16.dp))
                Spacer(Modifier.size(6.dp))
                Text(if (checkingUpdate) "Проверка…" else "Проверить обновления", fontWeight = FontWeight.SemiBold)
            }

            if (!updateStatusText.isNullOrEmpty()) {
                Text(
                    updateStatusText,
                    color = if (updateInfo?.hasUpdate == true) c.accent else c.muted,
                    fontSize = 12.sp,
                )
            }

            if (updateInfo?.hasUpdate == true) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(c.surface2)
                        .border(1.dp, c.accent.copy(alpha = 0.5f), RoundedCornerShape(10.dp))
                        .padding(10.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        "Доступно обновление: v${updateInfo.latestVersion}",
                        color = c.text,
                        fontWeight = FontWeight.Bold,
                        fontSize = 13.sp,
                    )
                    if (updateInfo.releaseNotes.isNotBlank()) {
                        Text(
                            updateInfo.releaseNotes.take(240),
                            color = c.muted,
                            fontSize = 12.sp,
                            lineHeight = 16.sp,
                        )
                    }
                    Button(
                        onClick = { openUrl(updateInfo.apkDownloadUrl ?: updateInfo.releaseUrl) },
                        modifier = Modifier.fillMaxWidth(),
                        colors = ButtonDefaults.buttonColors(containerColor = c.success, contentColor = Color.White),
                        shape = RoundedCornerShape(8.dp),
                    ) {
                        Icon(Icons.Default.Download, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.size(6.dp))
                        Text("Скачать APK v${updateInfo.latestVersion}", fontWeight = FontWeight.Bold)
                    }
                }
            }
        }

        // 4. GitHub репозиторий
        SettingsCard(title = "О проекте и GitHub") {
            Text(
                "Исходный код веб-версии и нативного Android-приложения, релизы APK и история обновлений доступны на GitHub.",
                color = c.muted,
                fontSize = 12.5.sp,
                lineHeight = 17.sp,
            )
            OutlinedButton(
                onClick = { openUrl(UpdateChecker.GITHUB_REPO_URL) },
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(10.dp),
            ) {
                Icon(Icons.AutoMirrored.Filled.OpenInNew, contentDescription = null, tint = c.text, modifier = Modifier.size(15.dp))
                Spacer(Modifier.size(6.dp))
                Text("Открыть репозиторий GitHub", color = c.text, fontSize = 13.sp)
            }
            OutlinedButton(
                onClick = { openUrl(UpdateChecker.GITHUB_RELEASES_URL) },
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(10.dp),
            ) {
                Icon(Icons.Default.Download, contentDescription = null, tint = c.text, modifier = Modifier.size(15.dp))
                Spacer(Modifier.size(6.dp))
                Text("Все релизы (APK)", color = c.text, fontSize = 13.sp)
            }
        }

        // 5. Информация о системе и ресурсах (перенесено из верхнего окна Инфо)
        SettingsCard(title = "Информация о системе") {
            InfoRow("Нативный OpenCV 4.10 C++", if (LumiStackApp.openCvReady) "Активен" else "Ошибка", LumiStackApp.openCvReady)
            InfoRow("Потоки CPU", "$maxCores потоков", true)
            InfoRow("Физическая ОЗУ", totalRamGb, true)
            InfoRow("Свободно ОЗУ сейчас", availRamMb, true)
            InfoRow("Android API", "${Build.VERSION.RELEASE} (SDK ${Build.VERSION.SDK_INT})", true)
            InfoRow("Увеличенный Heap (largeHeap)", "Включён", true)
        }

        Spacer(Modifier.height(12.dp))
    }
}

@Composable
private fun SettingsCard(
    title: String,
    content: @Composable () -> Unit,
) {
    val c = LocalLumiColors.current
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(c.surface)
            .border(1.dp, c.border, RoundedCornerShape(14.dp))
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text(title, color = c.text, fontSize = 15.sp, fontWeight = FontWeight.Bold)
        content()
    }
}

@Composable
private fun <T> SettingsSegmentedRow(
    items: List<Pair<T, String>>,
    selected: T,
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
                    .clickable { onSelect(value) }
                    .padding(vertical = 8.dp, horizontal = 4.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    label,
                    color = if (active) Color.White else c.text,
                    fontSize = 12.sp,
                    fontWeight = if (active) FontWeight.Bold else FontWeight.Medium,
                )
            }
        }
    }
}

@Composable
private fun SettingsSwitchRow(
    label: String,
    checked: Boolean,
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
            colors = SwitchDefaults.colors(checkedThumbColor = Color.White, checkedTrackColor = c.accent),
        )
    }
}

@Composable
private fun InfoRow(label: String, value: String, ok: Boolean) {
    val c = LocalLumiColors.current
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Text(label, color = c.text, fontSize = 13.sp)
        Text(
            value,
            color = if (ok) c.success else c.warn,
            fontSize = 13.sp,
            fontWeight = FontWeight.Bold,
        )
    }
}
