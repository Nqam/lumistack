package com.lumistack.app.engine

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import androidx.core.content.FileProvider
import androidx.exifinterface.media.ExifInterface
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.io.FileOutputStream

object ExporterEngine {

    private val INVALID_FILE_CHARS = Regex("[\\\\/:*?\"<>|]+")
    private val TRAILING_NUMBERS = Regex("^(.*?)(\\d+)$")

    fun buildOutputBaseName(fileNames: List<String>, mode: AppMode): String {
        val suffix = if (mode == AppMode.FOCUS) "_focus_stacked" else "_hdr"
        fun sanitize(s: String) = s.replace(INVALID_FILE_CHARS, "_").trim()
        fun stripExt(name: String): String {
            val idx = name.lastIndexOf('.')
            return if (idx > 0) name.substring(0, idx) else name
        }

        if (fileNames.isEmpty()) return "lumistack$suffix"
        val firstStem = sanitize(stripExt(fileNames.first()))
        val lastStem = sanitize(stripExt(fileNames.last()))
        if (firstStem.isEmpty()) return "lumistack$suffix"
        if (fileNames.size == 1) return "$firstStem$suffix"

        val m1 = TRAILING_NUMBERS.matchEntire(firstStem)
        val m2 = TRAILING_NUMBERS.matchEntire(lastStem)
        if (m1 != null && m2 != null &&
            m1.groupValues[1].equals(m2.groupValues[1], ignoreCase = true) &&
            m1.groupValues[2] != m2.groupValues[2]
        ) {
            return "${m1.groupValues[1]}${m1.groupValues[2]}-${m2.groupValues[2]}$suffix"
        }
        return "$firstStem$suffix"
    }

    private fun copyExifTagsToJpegFile(context: Context, targetFile: File, sourceUri: Uri?, exifMeta: FrameExif?) {
        try {
            val dstExif = ExifInterface(targetFile)
            var copied = false
            if (sourceUri != null) {
                context.contentResolver.openInputStream(sourceUri)?.use { srcStream ->
                    val srcExif = ExifInterface(srcStream)
                    val tags = listOf(
                        ExifInterface.TAG_MAKE,
                        ExifInterface.TAG_MODEL,
                        ExifInterface.TAG_EXPOSURE_TIME,
                        ExifInterface.TAG_F_NUMBER,
                        ExifInterface.TAG_PHOTOGRAPHIC_SENSITIVITY,
                        ExifInterface.TAG_FOCAL_LENGTH,
                        ExifInterface.TAG_DATETIME_ORIGINAL,
                        ExifInterface.TAG_WHITE_BALANCE,
                        ExifInterface.TAG_FLASH,
                    )
                    for (t in tags) {
                        srcExif.getAttribute(t)?.let {
                            dstExif.setAttribute(t, it)
                            copied = true
                        }
                    }
                }
            }
            if (!copied && exifMeta != null) {
                exifMeta.make?.let { dstExif.setAttribute(ExifInterface.TAG_MAKE, it) }
                exifMeta.model?.let { dstExif.setAttribute(ExifInterface.TAG_MODEL, it) }
                exifMeta.exposureTime?.let { dstExif.setAttribute(ExifInterface.TAG_EXPOSURE_TIME, it.toString()) }
                exifMeta.fNumber?.let { dstExif.setAttribute(ExifInterface.TAG_F_NUMBER, it.toString()) }
                exifMeta.iso?.let { dstExif.setAttribute(ExifInterface.TAG_PHOTOGRAPHIC_SENSITIVITY, it.toString()) }
            }
            dstExif.setAttribute(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL.toString())
            dstExif.setAttribute(ExifInterface.TAG_SOFTWARE, "LumiStack Android")
            dstExif.saveAttributes()
        } catch (_: Throwable) {
            // Non-fatal
        }
    }

    private fun writeExportTempFile(
        context: Context,
        result: StackResult,
        format: ExportFormat,
        jpegQuality: Int,
        baseName: String,
    ): Triple<File, String, Pair<Boolean, String>> {
        val exportDir = File(context.cacheDir, "exports").apply { mkdirs() }
        exportDir.listFiles()?.forEach { old ->
            if (System.currentTimeMillis() - old.lastModified() > 600_000L) old.delete()
        }

        return when (format) {
            ExportFormat.TIFF16 -> {
                val fileName = "${baseName}_16bit.tiff"
                val outFile = File(exportDir, fileName)
                val tiffBytes = Tiff16Encoder.encodeTiff16Rgb(result.width, result.height, result.floatRgb)
                FileOutputStream(outFile).use { it.write(tiffBytes) }
                Triple(
                    outFile,
                    "image/tiff",
                    false to "TIFF 16-bit (48-bit RGB без сжатия) сохранён с максимальной глубиной цвета.",
                )
            }
            ExportFormat.PNG -> {
                val fileName = "$baseName.png"
                val outFile = File(exportDir, fileName)
                FileOutputStream(outFile).use { out ->
                    result.resultBitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
                }
                Triple(
                    outFile,
                    "image/png",
                    false to "PNG сохранён без потерь в полном разрешении.",
                )
            }
            ExportFormat.JPEG -> {
                val q = jpegQuality.coerceIn(90, 100)
                val fileName = "$baseName.jpg"
                val outFile = File(exportDir, fileName)
                FileOutputStream(outFile).use { out ->
                    result.resultBitmap.compress(Bitmap.CompressFormat.JPEG, q, out)
                }
                copyExifTagsToJpegFile(context, outFile, result.sourceUri, result.exif)
                Triple(
                    outFile,
                    "image/jpeg",
                    true to "JPEG ($q%) сохранён в полном разрешении с переносом EXIF-метаданных.",
                )
            }
        }
    }

    suspend fun saveToGallery(
        context: Context,
        result: StackResult,
        format: ExportFormat,
        jpegQuality: Int,
        sourceFileNames: List<String>,
        mode: AppMode,
    ): ExportOutput = withContext(Dispatchers.IO) {
        val baseName = buildOutputBaseName(sourceFileNames, mode)
        val (tempFile, mimeType, exifInfo) = writeExportTempFile(context, result, format, jpegQuality, baseName)
        try {
            val values = ContentValues().apply {
                put(MediaStore.Images.Media.DISPLAY_NAME, tempFile.name)
                put(MediaStore.Images.Media.MIME_TYPE, mimeType)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/LumiStack")
                    put(MediaStore.Images.Media.IS_PENDING, 1)
                }
            }
            val resolver = context.contentResolver
            val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
                ?: throw IllegalStateException("Не удалось создать запись в галерее MediaStore.")

            resolver.openOutputStream(uri)?.use { out ->
                tempFile.inputStream().use { inp -> inp.copyTo(out) }
            } ?: throw IllegalStateException("Не удалось записать файл в галерею.")

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                values.clear()
                values.put(MediaStore.Images.Media.IS_PENDING, 0)
                resolver.update(uri, values, null, null)
            }

            ExportOutput(
                uri = uri,
                fileName = tempFile.name,
                mimeType = mimeType,
                sizeBytes = tempFile.length(),
                exifPreserved = exifInfo.first,
                exifNotice = exifInfo.second,
            )
        } finally {
            tempFile.delete()
        }
    }

    suspend fun shareExport(
        context: Context,
        result: StackResult,
        format: ExportFormat,
        jpegQuality: Int,
        sourceFileNames: List<String>,
        mode: AppMode,
    ): ExportOutput = withContext(Dispatchers.IO) {
        val baseName = buildOutputBaseName(sourceFileNames, mode)
        val (tempFile, mimeType, exifInfo) = writeExportTempFile(context, result, format, jpegQuality, baseName)
        val contentUri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", tempFile)

        withContext(Dispatchers.Main) {
            val shareIntent = Intent(Intent.ACTION_SEND).apply {
                type = mimeType
                putExtra(Intent.EXTRA_STREAM, contentUri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            val chooser = Intent.createChooser(shareIntent, tempFile.name).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(chooser)
        }

        ExportOutput(
            uri = contentUri,
            fileName = tempFile.name,
            mimeType = mimeType,
            sizeBytes = tempFile.length(),
            exifPreserved = exifInfo.first,
            exifNotice = exifInfo.second,
        )
    }
}
