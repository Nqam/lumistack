package com.lumistack.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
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
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.filled.Layers
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material.icons.filled.WbSunny
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.lumistack.app.engine.AppMode
import com.lumistack.app.ui.theme.LocalLumiColors

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun HomeScreen(onSelectMode: (AppMode) -> Unit) {
    val c = LocalLumiColors.current
    val cores = Runtime.getRuntime().availableProcessors()

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(
                "Фотостудия стекинга",
                color = c.text,
                fontSize = 22.sp,
                fontWeight = FontWeight.Bold,
            )
            Text(
                "Нативное объединение Focus Bracketing и Exposure Bracketing (HDR) на всех $cores ядрах CPU без потери качества.",
                color = c.muted,
                fontSize = 13.5.sp,
            )
        }

        ModeFeatureCard(
            icon = Icons.Default.Layers,
            pill = "Focus Bracketing",
            title = "Focus Stacking",
            description = "Автовыравнивание с компенсацией Focus Breathing и мультимасштабное пирамидальное слияние резких областей без ореолов.",
            chips = listOf("SML + Laplacian", "Карта резкости", "ECC + ORB"),
            cta = "Открыть Focus Stacking",
            onClick = { onSelectMode(AppMode.FOCUS) },
        )

        ModeFeatureCard(
            icon = Icons.Default.WbSunny,
            pill = "HDR / Bracketing",
            title = "Exposure Bracketing / HDR",
            description = "Анализ EXIF, сортировка по EV, выравнивание Ward MTB, подавление движения и 32-bit Linear HDR с Bilateral Tone Mapping.",
            chips = listOf("32-bit Radiance", "Bilateral Tone Map", "16-bit TIFF"),
            cta = "Открыть HDR Merging",
            onClick = { onSelectMode(AppMode.HDR) },
        )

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
                Text("Поддерживаемые форматы", color = c.text, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                PillBadge("Native C++ ($cores потоков)", highlighted = true)
            }
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                listOf("JPEG / JPG", "PNG", "HEIC / HEIF", "WebP", "Adobe DNG").forEach { fmt ->
                    PillBadge(fmt, highlighted = fmt != "Adobe DNG")
                }
            }
        }

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(14.dp))
                .background(c.surface)
                .border(1.dp, c.border, RoundedCornerShape(14.dp))
                .padding(14.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.Top,
        ) {
            Icon(
                Icons.Default.Shield,
                contentDescription = null,
                tint = c.success,
                modifier = Modifier.size(20.dp),
            )
            Text(
                "100% локальная обработка. Декодирование (ImageDecoder) и слияние выполняются нативно на OpenCV 4.10 C++ с полным доступом к ОЗУ и ядрам смартфона.",
                color = c.muted,
                fontSize = 12.5.sp,
                lineHeight = 18.sp,
            )
        }
        Spacer(Modifier.height(12.dp))
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ModeFeatureCard(
    icon: ImageVector,
    pill: String,
    title: String,
    description: String,
    chips: List<String>,
    cta: String,
    onClick: () -> Unit,
) {
    val c = LocalLumiColors.current
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(c.surface)
            .border(1.dp, c.border, RoundedCornerShape(14.dp))
            .clickable(onClick = onClick)
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                modifier = Modifier
                    .size(40.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(c.accent.copy(alpha = 0.14f)),
                contentAlignment = Alignment.Center,
            ) {
                Icon(icon, contentDescription = null, tint = c.accent, modifier = Modifier.size(22.dp))
            }
            PillBadge(pill, highlighted = false)
        }

        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(title, color = c.text, fontSize = 17.sp, fontWeight = FontWeight.Bold)
            Text(description, color = c.muted, fontSize = 13.sp, lineHeight = 18.sp)
        }

        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            chips.forEach { PillBadge(it, highlighted = false) }
        }

        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(cta, color = c.accent, fontWeight = FontWeight.SemiBold, fontSize = 13.5.sp)
            Icon(
                Icons.AutoMirrored.Filled.ArrowForward,
                contentDescription = null,
                tint = c.accent,
                modifier = Modifier.size(16.dp),
            )
        }
    }
}

@Composable
fun PillBadge(text: String, highlighted: Boolean) {
    val c = LocalLumiColors.current
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(999.dp))
            .background(if (highlighted) c.accent.copy(alpha = 0.14f) else c.surface2)
            .border(
                1.dp,
                if (highlighted) c.accent.copy(alpha = 0.45f) else c.border,
                RoundedCornerShape(999.dp),
            )
            .padding(horizontal = 10.dp, vertical = 4.dp),
    ) {
        Text(
            text = text,
            color = if (highlighted) c.accent else c.muted,
            fontSize = 11.5.sp,
            fontWeight = FontWeight.Medium,
        )
    }
}
