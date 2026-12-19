package com.lumistack.app.engine

import android.content.Context
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import android.provider.OpenableColumns
import androidx.exifinterface.media.ExifInterface
import org.opencv.android.Utils
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.imgproc.Imgproc
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

private val RAW_EXTENSIONS = setOf(
    "dng", "arw", "sr2", "srf", "raf", "cr2", "cr3", "crw",
    "nef", "nrw", "orf", "rw2", "pef", "srw", "3fr", "fff", "iiq", "x3f",
)

object ImageDecoderEngine {

    fun getExtension(fileName: String): String {
        val idx = fileName.lastIndexOf('.')
        return if (idx >= 0) fileName.substring(idx + 1).lowercase() else ""
    }

    fun isRawFile(fileName: String): Boolean = getExtension(fileName) in RAW_EXTENSIONS

    fun computeExposureScore(exif: FrameExif): Double? {
        val exp = exif.exposureTime
        val fn = exif.fNumber
        if (exp != null && exp > 0.0 && fn != null && fn > 0.0) {
            val iso = if (exif.iso != null && exif.iso > 0) exif.iso.toDouble() else 100.0
            val ratio = (exp * (iso / 100.0)) / (fn * fn)
            return ln(ratio) / ln(2.0)
        }
        val bias = exif.exposureBias
        if (bias != null && bias.isFinite()) return bias
        return null
    }

    fun estimateMeanLuminanceEv(rgbMat8u3: Mat): Double {
        val rows = rgbMat8u3.rows()
        val cols = rgbMat8u3.cols()
        val n = rows * cols
        val bytes = ByteArray(n * 3)
        rgbMat8u3.get(0, 0, bytes)
        val step = max(1, n / 40000)
        var sum = 0.0
        var count = 0
        var i = 0
        while (i < n) {
            val o = i * 3
            val r = bytes[o].toInt() and 0xFF
            val g = bytes[o + 1].toInt() and 0xFF
            val b = bytes[o + 2].toInt() and 0xFF
            sum += (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255.0
            count++
            i += step
        }
        val mean = max(1e-4, sum / max(1, count))
        return ln(mean) / ln(2.0)
    }

    fun queryDisplayNameAndSize(context: Context, uri: Uri): Pair<String, Long> {
        var name = "photo_${System.currentTimeMillis()}.jpg"
        var size = 0L
        context.contentResolver.query(
            uri,
            arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
            null,
            null,
            null,
        )?.use { cursor ->
            if (cursor.moveToFirst()) {
                val nIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                val sIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                if (nIdx >= 0 && !cursor.isNull(nIdx)) name = cursor.getString(nIdx)
                if (sIdx >= 0 && !cursor.isNull(sIdx)) size = cursor.getLong(sIdx)
            }
        }
        return name to size
    }

    fun readExifMetadata(context: Context, uri: Uri): FrameExif {
        return try {
            context.contentResolver.openInputStream(uri)?.use { stream ->
                val exif = ExifInterface(stream)
                val make = exif.getAttribute(ExifInterface.TAG_MAKE)?.trim()
                val model = exif.getAttribute(ExifInterface.TAG_MODEL)?.trim()
                val exposureTime = exif.getAttributeDouble(ExifInterface.TAG_EXPOSURE_TIME, Double.NaN)
                    .takeIf { it.isFinite() && it > 0.0 }
                val fNumber = exif.getAttributeDouble(ExifInterface.TAG_F_NUMBER, Double.NaN)
                    .takeIf { it.isFinite() && it > 0.0 }
                val iso = exif.getAttributeInt(ExifInterface.TAG_PHOTOGRAPHIC_SENSITIVITY, -1)
                    .takeIf { it > 0 }
                val bias = exif.getAttributeDouble(ExifInterface.TAG_EXPOSURE_BIAS_VALUE, Double.NaN)
                    .takeIf { it.isFinite() }
                val orientation = exif.getAttributeInt(ExifInterface.TAG_ORIENTATION, -1)
                    .takeIf { it > 0 }
                val focal = exif.getAttributeDouble(ExifInterface.TAG_FOCAL_LENGTH, Double.NaN)
                    .takeIf { it.isFinite() && it > 0.0 }
                val dateTime = exif.getAttribute(ExifInterface.TAG_DATETIME_ORIGINAL)

                val base = FrameExif(
                    make = make,
                    model = model,
                    exposureTime = exposureTime,
                    fNumber = fNumber,
                    iso = iso,
                    exposureBias = bias,
                    orientation = orientation,
                    focalLength = focal,
                    dateTime = dateTime,
                )
                base.copy(computedEv = computeExposureScore(base))
            } ?: FrameExif()
        } catch (_: Throwable) {
            FrameExif()
        }
    }

    data class ThumbnailInfo(
        val bitmap: Bitmap,
        val width: Int,
        val height: Int,
        val exif: FrameExif,
        val format: String,
    )

    fun createThumbnail(
        context: Context,
        uri: Uri,
        fileName: String,
        maxDim: Int = 320,
    ): ThumbnailInfo {
        val ext = getExtension(fileName)
        val exif = readExifMetadata(context, uri)
        var origW = 0
        var origH = 0

        val source = ImageDecoder.createSource(context.contentResolver, uri)
        val bmp = try {
            ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
                origW = info.size.width
                origH = info.size.height
                val scale = min(1.0, maxDim.toDouble() / max(1, max(origW, origH)))
                val tw = max(1, (origW * scale).roundToInt())
                val th = max(1, (origH * scale).roundToInt())
                decoder.setTargetSize(tw, th)
                decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            }
        } catch (err: Throwable) {
            if (isRawFile(fileName)) {
                throw IllegalArgumentException(
                    "Формат RAW ($fileName) не поддерживается системным декодером Android. Конвертируйте файл в Adobe DNG или JPEG."
                )
            }
            throw IllegalArgumentException("Не удалось открыть $fileName: ${err.message ?: "повреждённый файл"}")
        }

        return ThumbnailInfo(
            bitmap = bmp,
            width = origW,
            height = origH,
            exif = exif,
            format = ext.uppercase().ifEmpty { "IMG" },
        )
    }

    data class DecodedMatFrame(
        val rgbMat: Mat, // CV_8UC3 in RGB order
        val width: Int,
        val height: Int,
        val originalWidth: Int,
        val originalHeight: Int,
        val exif: FrameExif,
    )

    fun decodeToMatRgb(
        context: Context,
        uri: Uri,
        fileName: String,
        maxDim: Int? = null,
    ): DecodedMatFrame {
        val exif = readExifMetadata(context, uri)
        var origW = 0
        var origH = 0

        val source = ImageDecoder.createSource(context.contentResolver, uri)
        val bmp = try {
            ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
                origW = info.size.width
                origH = info.size.height
                if (maxDim != null && max(origW, origH) > maxDim) {
                    val scale = maxDim.toDouble() / max(origW, origH)
                    decoder.setTargetSize(
                        max(1, (origW * scale).roundToInt()),
                        max(1, (origH * scale).roundToInt()),
                    )
                }
                decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                decoder.isMutableRequired = false
            }
        } catch (err: Throwable) {
            if (isRawFile(fileName)) {
                throw IllegalArgumentException(
                    "Файл RAW ($fileName) не поддерживается декодером Android. Используйте Adobe DNG или JPEG."
                )
            }
            throw IllegalArgumentException("Ошибка декодирования $fileName: ${err.message ?: "повреждённый файл"}")
        }

        val argbBmp = if (bmp.config != Bitmap.Config.ARGB_8888) {
            bmp.copy(Bitmap.Config.ARGB_8888, false).also { bmp.recycle() }
        } else {
            bmp
        }

        val rgbaMat = Mat(argbBmp.height, argbBmp.width, CvType.CV_8UC4)
        val rgbMat = Mat()
        try {
            Utils.bitmapToMat(argbBmp, rgbaMat)
            Imgproc.cvtColor(rgbaMat, rgbMat, Imgproc.COLOR_RGBA2RGB)
        } finally {
            rgbaMat.release()
            argbBmp.recycle()
        }

        return DecodedMatFrame(
            rgbMat = rgbMat,
            width = rgbMat.cols(),
            height = rgbMat.rows(),
            originalWidth = if (origW > 0) origW else rgbMat.cols(),
            originalHeight = if (origH > 0) origH else rgbMat.rows(),
            exif = exif,
        )
    }

    fun matRgbToBitmap(rgbMat8u3: Mat): Bitmap {
        val rgba = Mat()
        try {
            Imgproc.cvtColor(rgbMat8u3, rgba, Imgproc.COLOR_RGB2RGBA)
            val bmp = Bitmap.createBitmap(rgbMat8u3.cols(), rgbMat8u3.rows(), Bitmap.Config.ARGB_8888)
            Utils.matToBitmap(rgba, bmp)
            return bmp
        } finally {
            rgba.release()
        }
    }
}
