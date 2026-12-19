package com.lumistack.app

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Layers
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.WbSunny
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.viewmodel.compose.viewModel
import com.lumistack.app.engine.AppMode
import com.lumistack.app.ui.LumiStackViewModel
import com.lumistack.app.ui.screens.HomeScreen
import com.lumistack.app.ui.screens.ResultScreen
import com.lumistack.app.ui.screens.SettingsScreen
import com.lumistack.app.ui.screens.WorkspaceScreen
import com.lumistack.app.ui.theme.LocalLumiColors
import com.lumistack.app.ui.theme.LumiStackTheme

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            val vm: LumiStackViewModel = viewModel()
            LumiStackTheme(darkTheme = vm.darkTheme) {
                LumiStackRoot(vm)
            }
        }
    }
}

@Composable
private fun LumiStackRoot(vm: LumiStackViewModel) {
    val c = LocalLumiColors.current
    val ctx = LocalContext.current

    BackHandler(enabled = vm.mode != AppMode.HOME || vm.result != null) {
        when {
            vm.result != null -> vm.backToSources()
            !vm.processing -> vm.switchMode(AppMode.HOME)
        }
    }

    Scaffold(
        containerColor = c.bg,
        topBar = {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(c.surface)
                    .statusBarsPadding(),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 14.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    if (vm.mode != AppMode.HOME) {
                        IconButton(
                            onClick = {
                                if (vm.result != null) vm.backToSources()
                                else if (!vm.processing) vm.switchMode(AppMode.HOME)
                            },
                            modifier = Modifier
                                .size(34.dp)
                                .clip(RoundedCornerShape(8.dp))
                                .border(1.dp, c.border, RoundedCornerShape(8.dp)),
                        ) {
                            Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Назад", tint = c.text, modifier = Modifier.size(18.dp))
                        }
                    } else {
                        Icon(Icons.Default.Layers, contentDescription = null, tint = c.accent, modifier = Modifier.size(24.dp))
                    }

                    Column {
                        Text("LumiStack", color = c.text, fontWeight = FontWeight.Bold, fontSize = 16.sp)
                        Text(
                            when (vm.mode) {
                                AppMode.HOME -> "Focus & HDR Studio (Native)"
                                AppMode.FOCUS -> "Focus Stacking"
                                AppMode.HDR -> "HDR / Bracketing"
                                AppMode.SETTINGS -> "Настройки и система"
                            },
                            color = c.muted,
                            fontSize = 11.sp,
                        )
                    }
                }

                val update = vm.updateInfo
                if (update != null && update.hasUpdate && !vm.updateBannerDismissed) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(c.accent.copy(alpha = 0.14f))
                            .padding(horizontal = 12.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Row(
                            modifier = Modifier.weight(1f),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Icon(Icons.Default.Download, contentDescription = null, tint = c.accent, modifier = Modifier.size(16.dp))
                            Text(
                                "Доступно обновление v${update.latestVersion}",
                                color = c.text,
                                fontSize = 12.5.sp,
                                fontWeight = FontWeight.SemiBold,
                            )
                        }
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Button(
                                onClick = {
                                    val url = update.apkDownloadUrl ?: update.releaseUrl
                                    runCatching {
                                        ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                                    }
                                },
                                colors = ButtonDefaults.buttonColors(containerColor = c.accent, contentColor = Color.White),
                                shape = RoundedCornerShape(8.dp),
                                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                            ) {
                                Text("Скачать", fontSize = 12.sp, fontWeight = FontWeight.Bold)
                            }
                            IconButton(
                                onClick = { vm.dismissUpdateBanner() },
                                modifier = Modifier.size(28.dp),
                            ) {
                                Icon(Icons.Default.Close, contentDescription = "Скрыть", tint = c.muted, modifier = Modifier.size(16.dp))
                            }
                        }
                    }
                }

                HorizontalDivider(color = c.border)
            }
        },
        bottomBar = {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(c.surface)
                    .navigationBarsPadding(),
            ) {
                HorizontalDivider(color = c.border)
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = 6.dp, horizontal = 8.dp),
                    horizontalArrangement = Arrangement.SpaceAround,
                ) {
                    BottomTabItem(Icons.Default.Home, "Главная", vm.mode == AppMode.HOME, !vm.processing) {
                        vm.switchMode(AppMode.HOME)
                    }
                    BottomTabItem(Icons.Default.Layers, "Focus", vm.mode == AppMode.FOCUS, !vm.processing) {
                        vm.switchMode(AppMode.FOCUS)
                    }
                    BottomTabItem(Icons.Default.WbSunny, "HDR", vm.mode == AppMode.HDR, !vm.processing) {
                        vm.switchMode(AppMode.HDR)
                    }
                    BottomTabItem(Icons.Default.Settings, "Настройки", vm.mode == AppMode.SETTINGS, !vm.processing) {
                        vm.switchMode(AppMode.SETTINGS)
                    }
                }
            }
        },
    ) { innerPadding ->
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding),
        ) {
            when {
                vm.mode == AppMode.HOME -> HomeScreen { vm.switchMode(it) }
                vm.mode == AppMode.SETTINGS -> SettingsScreen(
                    darkTheme = vm.darkTheme,
                    defaultQuality = vm.defaultQuality,
                    defaultExportFormat = vm.defaultExportFormat,
                    defaultJpegQuality = vm.defaultJpegQuality,
                    autoSortByName = vm.autoSortByName,
                    cpuThreadLimit = vm.cpuThreadLimit,
                    autoCheckUpdates = vm.autoCheckUpdates,
                    checkingUpdate = vm.checkingUpdate,
                    updateInfo = vm.updateInfo,
                    updateStatusText = vm.updateStatusText,
                    onSetDarkTheme = { vm.setDarkThemeEnabled(it) },
                    onSetDefaultQuality = { vm.updateDefaultQuality(it) },
                    onSetDefaultExportFormat = { vm.updateDefaultExportFormat(it) },
                    onSetDefaultJpegQuality = { vm.updateDefaultJpegQuality(it) },
                    onSetAutoSortByName = { vm.toggleAutoSortByName(it) },
                    onSetCpuThreadLimit = { vm.updateCpuThreadLimit(it) },
                    onSetAutoCheckUpdates = { vm.updateAutoCheckUpdates(it) },
                    onCheckUpdates = { vm.checkForUpdates(manual = true) },
                    onClearCache = { vm.clearExportCache() },
                )
                vm.result != null -> ResultScreen(
                    mode = vm.mode,
                    result = vm.result!!,
                    sourceFileNames = vm.currentFrames.filter { it.error == null }.map { it.fileName },
                    defaultExportFormat = vm.defaultExportFormat,
                    defaultJpegQuality = vm.defaultJpegQuality,
                    exportBusy = vm.exportBusy,
                    saveFeedback = vm.saveFeedback,
                    onSaveGallery = { fmt, q -> vm.saveToGallery(fmt, q) },
                    onShare = { fmt, q -> vm.shareResult(fmt, q) },
                    onReprocess = { vm.reprocess() },
                    onBackToSources = { vm.backToSources() },
                )
                else -> WorkspaceScreen(
                    mode = vm.mode,
                    frames = vm.currentFrames,
                    loadingThumbs = vm.loadingThumbs,
                    processing = vm.processing,
                    progress = vm.progress,
                    errorMsg = vm.errorMsg,
                    focusOptions = vm.focusOptions,
                    hdrOptions = vm.hdrOptions,
                    autoSortByName = vm.autoSortByName,
                    onAddUris = { vm.addUris(it) },
                    onRemoveFrame = { vm.removeFrame(it) },
                    onMoveFrame = { idx, d -> vm.moveFrame(idx, d) },
                    onClearAll = { vm.clearAllFrames() },
                    onSortByName = { vm.sortByName() },
                    onToggleAutoSortByName = { vm.toggleAutoSortByName(it) },
                    onChangeFocusOptions = { vm.focusOptions = it },
                    onChangeHdrOptions = { vm.hdrOptions = it },
                    onRun = { vm.runProcessing() },
                    onCancel = { vm.cancelProcessing() },
                )
            }
        }
    }
}

@Composable
private fun BottomTabItem(
    icon: ImageVector,
    label: String,
    active: Boolean,
    enabled: Boolean,
    onClick: () -> Unit,
) {
    val c = LocalLumiColors.current
    Column(
        modifier = Modifier
            .clip(RoundedCornerShape(10.dp))
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 4.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        Icon(
            icon,
            contentDescription = label,
            tint = if (active) c.accent else c.muted,
            modifier = Modifier.size(19.dp),
        )
        Text(
            label,
            color = if (active) c.accent else c.muted,
            fontSize = 11.sp,
            fontWeight = if (active) FontWeight.Bold else FontWeight.Medium,
        )
    }
}
