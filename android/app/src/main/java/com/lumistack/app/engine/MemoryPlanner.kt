package com.lumistack.app.engine

import android.app.ActivityManager
import android.content.Context
import org.opencv.core.CvType
import org.opencv.core.Mat
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

data class TileRect(
    val x: Int,
    val y: Int,
    val width: Int,
    val height: Int,
    val padX: Int,
    val padY: Int,
    val padWidth: Int,
    val padHeight: Int,
)

object MemoryPlanner {

    fun assessMemoryPlan(
        context: Context,
        width: Int,
        height: Int,
        frameCount: Int,
        forceTileSize: Int? = null,
    ): MemoryPlan {
        val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
        val info = ActivityManager.MemoryInfo()
        am?.getMemoryInfo(info)

        val totalRamGb = if (info.totalMem > 0) info.totalMem / (1024.0 * 1024.0 * 1024.0) else 6.0
        val availMb = if (info.availMem > 0) info.availMem / (1024L * 1024L) else 2048L
        val cores = Runtime.getRuntime().availableProcessors().coerceAtLeast(2)

        // Native C++ OpenCV heap is NOT restricted by JVM Dalvik heap; scale with physical RAM
        val tilePixelThreshold = when {
            totalRamGb >= 7.5 -> 26_000_000L // 12-24 MP stacks run in a single pass on flagship phones
            totalRamGb >= 5.0 -> 14_000_000L
            else -> 8_000_000L
        }

        val totalPixels = width.toLong() * height.toLong()
        var useTiling = if (forceTileSize != null) true else totalPixels > tilePixelThreshold
        val tileSize = forceTileSize ?: when {
            totalRamGb >= 7.5 -> 1536
            totalRamGb >= 5.0 -> 1280
            else -> 1024
        }
        val overlap = min(96, tileSize / 6)

        if (tileSize >= max(width, height) && forceTileSize == null) {
            useTiling = false
        }

        val maxBatchBytes = when {
            totalRamGb >= 9.5 -> 900_000_000L
            totalRamGb >= 7.5 -> 600_000_000L
            totalRamGb >= 5.0 -> 320_000_000L
            else -> 160_000_000L
        }

        val warning = if (totalRamGb < 4.0 && totalPixels > 24_000_000L) {
            "Большое разрешение (${String.format("%.1f", totalPixels / 1e6)} МП, $frameCount кадр.): включена потоковая обработка тайлами."
        } else null

        return MemoryPlan(
            totalRamGb = totalRamGb,
            availableRamMb = availMb,
            cores = cores,
            tilePixelThreshold = tilePixelThreshold,
            useTiling = useTiling,
            tileSize = tileSize,
            overlap = overlap,
            maxBatchBytes = maxBatchBytes,
            warning = warning,
        )
    }

    fun buildTileGrid(width: Int, height: Int, tileSize: Int, overlap: Int): List<TileRect> {
        val tiles = ArrayList<TileRect>()
        var y = 0
        while (y < height) {
            var x = 0
            while (x < width) {
                val tw = min(tileSize, width - x)
                val th = min(tileSize, height - y)
                val padX = max(0, x - overlap)
                val padY = max(0, y - overlap)
                val padRight = min(width, x + tw + overlap)
                val padBottom = min(height, y + th + overlap)
                tiles.add(
                    TileRect(
                        x = x,
                        y = y,
                        width = tw,
                        height = th,
                        padX = padX,
                        padY = padY,
                        padWidth = padRight - padX,
                        padHeight = padBottom - padY,
                    )
                )
                x += tileSize
            }
            y += tileSize
        }
        return tiles
    }

    fun extractTileRgb(srcRgb8u: Mat, tile: TileRect): Mat {
        val roi = org.opencv.core.Rect(tile.padX, tile.padY, tile.padWidth, tile.padHeight)
        return srcRgb8u.submat(roi).clone()
    }

    fun blendTileIntoOutput(
        tileRgb8u: Mat,
        tileFloatRgb: FloatArray?,
        tile: TileRect,
        fullWidth: Int,
        fullHeight: Int,
        outFloatAccum: FloatArray,
        outWeightAccum: FloatArray,
        overlap: Int,
    ) {
        val pw = tile.padWidth
        val ph = tile.padHeight
        val rgbBytes: ByteArray? = if (tileFloatRgb == null) {
            ByteArray(pw * ph * 3).also { tileRgb8u.get(0, 0, it) }
        } else null

        for (py in 0 until ph) {
            val gy = tile.padY + py
            if (gy < 0 || gy >= fullHeight) continue

            var wy = 1.0f
            if (tile.padY > 0 && py < overlap) {
                wy = (0.5 - 0.5 * cos(PI * (py + 0.5) / overlap)).toFloat()
            } else if (tile.padY + ph < fullHeight && py >= ph - overlap) {
                val d = ph - 1 - py
                wy = (0.5 - 0.5 * cos(PI * (d + 0.5) / overlap)).toFloat()
            }

            for (px in 0 until pw) {
                val gx = tile.padX + px
                if (gx < 0 || gx >= fullWidth) continue

                var wx = 1.0f
                if (tile.padX > 0 && px < overlap) {
                    wx = (0.5 - 0.5 * cos(PI * (px + 0.5) / overlap)).toFloat()
                } else if (tile.padX + pw < fullWidth && px >= pw - overlap) {
                    val d = pw - 1 - px
                    wx = (0.5 - 0.5 * cos(PI * (d + 0.5) / overlap)).toFloat()
                }

                val w = max(1e-4f, wx * wy)
                val gi = gy * fullWidth + gx
                val g3 = gi * 3
                val p3 = (py * pw + px) * 3

                if (tileFloatRgb != null) {
                    outFloatAccum[g3] += tileFloatRgb[p3] * w
                    outFloatAccum[g3 + 1] += tileFloatRgb[p3 + 1] * w
                    outFloatAccum[g3 + 2] += tileFloatRgb[p3 + 2] * w
                } else if (rgbBytes != null) {
                    outFloatAccum[g3] += ((rgbBytes[p3].toInt() and 0xFF) / 255.0f) * w
                    outFloatAccum[g3 + 1] += ((rgbBytes[p3 + 1].toInt() and 0xFF) / 255.0f) * w
                    outFloatAccum[g3 + 2] += ((rgbBytes[p3 + 2].toInt() and 0xFF) / 255.0f) * w
                }
                outWeightAccum[gi] += w
            }
        }
    }

    fun finalizeTiledAccumulators(
        outFloatAccum: FloatArray,
        outWeightAccum: FloatArray,
        width: Int,
        height: Int,
    ): Pair<Mat, FloatArray> {
        val n = width * height
        val rgbBytes = ByteArray(n * 3)
        val floatRgb = FloatArray(n * 3)

        for (i in 0 until n) {
            val w = if (outWeightAccum[i] > 0f) 1.0f / outWeightAccum[i] else 1.0f
            val i3 = i * 3
            val r = (outFloatAccum[i3] * w).coerceIn(0f, 1f)
            val g = (outFloatAccum[i3 + 1] * w).coerceIn(0f, 1f)
            val b = (outFloatAccum[i3 + 2] * w).coerceIn(0f, 1f)
            floatRgb[i3] = r
            floatRgb[i3 + 1] = g
            floatRgb[i3 + 2] = b
            rgbBytes[i3] = kotlin.math.round(r * 255f).toInt().coerceIn(0, 255).toByte()
            rgbBytes[i3 + 1] = kotlin.math.round(g * 255f).toInt().coerceIn(0, 255).toByte()
            rgbBytes[i3 + 2] = kotlin.math.round(b * 255f).toInt().coerceIn(0, 255).toByte()
        }

        val mat = Mat(height, width, CvType.CV_8UC3)
        mat.put(0, 0, rgbBytes)
        return mat to floatRgb
    }
}
