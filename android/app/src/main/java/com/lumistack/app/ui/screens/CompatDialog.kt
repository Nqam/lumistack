package com.lumistack.app.ui.screens

import android.app.ActivityManager
import android.content.Context
import android.os.Build
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import com.lumistack.app.LumiStackApp
import com.lumistack.app.ui.theme.LocalLumiColors

@Composable
fun CompatDialog(onDismiss: () -> Unit) {
    val c = LocalLumiColors.current
    val ctx = LocalContext.current
    val am = ctx.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
    val memInfo = ActivityManager.MemoryInfo()
    am?.getMemoryInfo(memInfo)
    val totalRamGb = if (memInfo.totalMem > 0) String.format("%.1f ГБ", memInfo.totalMem / (1024.0 * 1024.0 * 1024.0)) else "—"
    val availRamMb = if (memInfo.availMem > 0) "${memInfo.availMem / (1024L * 1024L)} МБ" else "—"
    val cores = Runtime.getRuntime().availableProcessors()

    Dialog(onDismissRequest = onDismiss) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(16.dp))
                .background(c.surface)
                .border(1.dp, c.border, RoundedCornerShape(16.dp))
                .padding(18.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    "Ресурсы устройства (Native)",
                    color = c.text,
                    fontSize = 16.sp,
                    fontWeight = FontWeight.Bold,
                )
                IconButton(onClick = onDismiss) {
                    Icon(Icons.Default.Close, contentDescription = "Закрыть", tint = c.muted)
                }
            }

            CompatRow("Нативный OpenCV 4.10 C++", if (LumiStackApp.openCvReady) "Активен" else "Ошибка", LumiStackApp.openCvReady)
            CompatRow("Многопоточность CPU", "$cores потоков", true)
            CompatRow("Физическая ОЗУ", totalRamGb, true)
            CompatRow("Свободно ОЗУ сейчас", availRamMb, true)
            CompatRow("Android API", "${Build.VERSION.RELEASE} (SDK ${Build.VERSION.SDK_INT})", true)
            CompatRow("Увеличенный Heap (largeHeap)", "Включён", true)

            HorizontalDivider(color = c.border)
            Text(
                "Нативная Android-версия использует все ядра процессора и нативную память C++ без ограничений браузерного WASM. Фотографии до 24 МП на флагманах обрабатываются за 1 проход без тайлов.",
                color = c.muted,
                fontSize = 12.sp,
                lineHeight = 17.sp,
            )
            Spacer(Modifier.height(2.dp))
            Button(
                onClick = onDismiss,
                modifier = Modifier.fillMaxWidth(),
                colors = ButtonDefaults.buttonColors(containerColor = c.accent, contentColor = Color.White),
                shape = RoundedCornerShape(10.dp),
            ) {
                Text("Понятно", fontWeight = FontWeight.SemiBold)
            }
        }
    }
}

@Composable
private fun CompatRow(label: String, value: String, ok: Boolean) {
    val c = LocalLumiColors.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 2.dp),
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
