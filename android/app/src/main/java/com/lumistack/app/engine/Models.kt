package com.lumistack.app.engine

import android.graphics.Bitmap
import android.net.Uri
import java.util.UUID

enum class AppMode {
    HOME,
    FOCUS,
    HDR,
    SETTINGS,
}

enum class FocusAlgorithm {
    PYRAMID,
    DMAP,
}

enum class AlignmentModel {
    AFFINE,
    HOMOGRAPHY,
    NONE,
}

enum class QualityMode {
    FULL,
    PREVIEW,
}

enum class ExportFormat {
    JPEG,
    PNG,
    TIFF16,
}

data class FocusStackOptions(
    val algorithm: FocusAlgorithm = FocusAlgorithm.PYRAMID,
    val alignment: AlignmentModel = AlignmentModel.AFFINE,
    val quality: QualityMode = QualityMode.FULL,
    val previewMaxDim: Int = 1600,
    val smoothRadius: Int = 3,
)

data class HdrMergeOptions(
    val autoSortByEv: Boolean = true,
    val align: Boolean = true,
    val ghostRemoval: Boolean = true,
    val toneStrength: Float = 0.45f,
    val saturation: Float = 1.0f,
    val quality: QualityMode = QualityMode.FULL,
    val previewMaxDim: Int = 1600,
)

data class FrameExif(
    val make: String? = null,
    val model: String? = null,
    val exposureTime: Double? = null,
    val fNumber: Double? = null,
    val iso: Int? = null,
    val exposureBias: Double? = null,
    val orientation: Int? = null,
    val focalLength: Double? = null,
    val dateTime: String? = null,
    val computedEv: Double? = null,
)

data class LoadedFrameItem(
    val id: String = UUID.randomUUID().toString(),
    val uri: Uri,
    val fileName: String,
    val sizeBytes: Long,
    val format: String,
    val width: Int? = null,
    val height: Int? = null,
    val thumbnail: Bitmap? = null,
    val exif: FrameExif = FrameExif(),
    val error: String? = null,
)

data class ProgressEvent(
    val stage: String,
    val percent: Int,
    val detail: String? = null,
)

data class RectROI(
    val x: Int,
    val y: Int,
    val width: Int,
    val height: Int,
)

data class CropInfo(
    val originalWidth: Int,
    val originalHeight: Int,
    val roi: RectROI,
    val croppedPercent: Double,
)

data class StackResult(
    val width: Int,
    val height: Int,
    val resultBitmap: Bitmap,
    val referenceBitmap: Bitmap,
    val focusMapBitmap: Bitmap? = null,
    val floatRgb: FloatArray? = null,
    val cropInfo: CropInfo,
    val tiled: Boolean,
    val elapsedMs: Long,
    val cpuThreadsUsed: Int,
    val sortedOrder: List<Int>? = null,
    val evValues: List<Double>? = null,
    val exif: FrameExif? = null,
    val sourceUri: Uri? = null,
)

data class MemoryPlan(
    val totalRamGb: Double,
    val availableRamMb: Long,
    val cores: Int,
    val tilePixelThreshold: Long,
    val useTiling: Boolean,
    val tileSize: Int,
    val overlap: Int,
    val maxBatchBytes: Long,
    val warning: String? = null,
)

data class ExportOutput(
    val uri: Uri?,
    val fileName: String,
    val mimeType: String,
    val sizeBytes: Long,
    val exifPreserved: Boolean,
    val exifNotice: String,
)

data class UpdateInfo(
    val latestVersion: String,
    val tagName: String,
    val releaseNotes: String,
    val releaseUrl: String,
    val apkDownloadUrl: String?,
    val hasUpdate: Boolean,
)
