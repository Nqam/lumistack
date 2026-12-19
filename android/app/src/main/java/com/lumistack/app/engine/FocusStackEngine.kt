package com.lumistack.app.engine

import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.Scalar
import org.opencv.core.Size
import org.opencv.imgproc.Imgproc
import kotlin.coroutines.coroutineContext
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

object FocusStackEngine {

    private fun choosePyramidLevels(width: Int, height: Int): Int {
        var levels = 1
        var s = min(width, height)
        while (s >= 32 && levels < 7) {
            s /= 2
            levels++
        }
        return max(3, levels)
    }

    private fun buildLaplacianPyramid(src32f3: Mat, levels: Int, scope: MatScope): Pair<List<Mat>, List<Mat>> {
        val gauss = ArrayList<Mat>(levels)
        gauss.add(src32f3)
        for (l in 1 until levels) {
            val down = scope.track(Mat())
            Imgproc.pyrDown(gauss[l - 1], down)
            gauss.add(down)
        }
        val lap = ArrayList<Mat>(levels)
        for (l in 0 until levels - 1) {
            val up = scope.track(Mat())
            Imgproc.pyrUp(gauss[l + 1], up, gauss[l].size())
            val diff = scope.track(Mat())
            Core.subtract(gauss[l], up, diff)
            lap.add(diff)
        }
        lap.add(gauss[levels - 1])
        return gauss to lap
    }

    private fun reconstructFromLaplacianPyramid(lap: List<Mat>, scope: MatScope): Mat {
        var current = scope.track(lap.last().clone())
        for (l in lap.size - 2 downTo 0) {
            val up = scope.track(Mat())
            Imgproc.pyrUp(current, up, lap[l].size())
            val next = scope.track(Mat())
            Core.add(up, lap[l], next)
            current = next
        }
        return current
    }

    /**
     * 100% Native OpenCV C++ multi-threaded Sum-Modified-Laplacian (SML) + central-difference Tenengrad.
     * Optimized for macro insect photography (thin hairs, bristles, antennae, compound eyes).
     */
    private fun computeLevelEnergyNative(gaussLevel32f3: Mat, isBase: Boolean, scope: MatScope): Mat {
        val gray = scope.track(Mat())
        Imgproc.cvtColor(gaussLevel32f3, gray, Imgproc.COLOR_RGB2GRAY)

        val kx = scope.track(Mat(1, 3, CvType.CV_32F).apply { put(0, 0, -1.0, 0.0, 1.0) })
        val ky = scope.track(Mat(3, 1, CvType.CV_32F).apply { put(0, 0, -1.0, 0.0, 1.0) })
        val gx = scope.track(Mat())
        val gy = scope.track(Mat())
        Imgproc.filter2D(gray, gx, CvType.CV_32F, kx)
        Imgproc.filter2D(gray, gy, CvType.CV_32F, ky)

        val grad = scope.track(Mat())
        Core.magnitude(gx, gy, grad)

        val energyRaw = if (isBase) {
            grad
        } else {
            val kLx = scope.track(Mat(1, 3, CvType.CV_32F).apply { put(0, 0, 1.0, -2.0, 1.0) })
            val kLy = scope.track(Mat(3, 1, CvType.CV_32F).apply { put(0, 0, 1.0, -2.0, 1.0) })
            val d2x = scope.track(Mat())
            val d2y = scope.track(Mat())
            Imgproc.filter2D(gray, d2x, CvType.CV_32F, kLx)
            Imgproc.filter2D(gray, d2y, CvType.CV_32F, kLy)

            val absX = scope.track(Mat())
            val absY = scope.track(Mat())
            Core.absdiff(d2x, Scalar.all(0.0), absX)
            Core.absdiff(d2y, Scalar.all(0.0), absY)

            val sml = scope.track(Mat())
            Core.add(absX, absY, sml)

            val combined = scope.track(Mat())
            Core.addWeighted(sml, 1.0, grad, 0.45, 0.0, combined)
            combined
        }

        // Normalize by (gray + 0.12) so flash/focus-breathing brightness shifts don't bias sharpness
        val denom = scope.track(Mat())
        Core.add(gray, Scalar.all(0.12), denom)
        val normed = scope.track(Mat())
        Core.divide(energyRaw, denom, normed)

        val smooth = scope.track(Mat())
        Imgproc.GaussianBlur(normed, smooth, Size(5.0, 5.0), 1.15)
        return smooth
    }

    /**
     * Parallelized 5x5 neighborhood consistency filter (inspired by PetteriAimonen/focus-stack).
     */
    suspend fun applyConsistencyFilter(
        winners: ShortArray,
        frameCount: Int,
        width: Int,
        height: Int,
        radius: Int = 2,
    ): ShortArray = coroutineScope {
        if (width < 8 || height < 8 || frameCount <= 1) return@coroutineScope winners
        val out = winners.copyOf()
        val winArea = (2 * radius + 1) * (2 * radius + 1)
        val minConsensus = floor(winArea * 0.28).toInt()
        val cores = Runtime.getRuntime().availableProcessors().coerceIn(2, 8)
        val yStart = radius
        val yEnd = height - radius
        val chunk = max(1, (yEnd - yStart + cores - 1) / cores)

        (0 until cores).map { c ->
            async(Dispatchers.Default) {
                val counts = IntArray(frameCount)
                val rowFrom = yStart + c * chunk
                val rowTo = min(yEnd, rowFrom + chunk)
                for (y in rowFrom until rowTo) {
                    for (x in radius until width - radius) {
                        counts.fill(0)
                        var bestIdx = winners[y * width + x].toInt()
                        var bestCnt = 0
                        for (dy in -radius..radius) {
                            val row = (y + dy) * width
                            for (dx in -radius..radius) {
                                val idx = winners[row + x + dx].toInt()
                                val cnt = ++counts[idx]
                                if (cnt > bestCnt) {
                                    bestCnt = cnt
                                    bestIdx = idx
                                }
                            }
                        }
                        val centerIdx = winners[y * width + x].toInt()
                        if (counts[centerIdx] < minConsensus && bestIdx != centerIdx) {
                            out[y * width + x] = bestIdx.toShort()
                        }
                    }
                }
            }
        }.awaitAll()

        out
    }

    private fun frameIndexColor(index: Int, total: Int): Triple<Int, Int, Int> {
        val t = if (total <= 1) 0.5 else index.toDouble() / (total - 1)
        val h = t * 4.5
        val i = floor(h).toInt()
        val f = h - i
        val q = 1.0 - f
        val (r, g, b) = when (i % 6) {
            0 -> Triple(0.2, 0.3 + 0.7 * f, 1.0)
            1 -> Triple(0.2, 1.0, q)
            2 -> Triple(f, 1.0, 0.2)
            3 -> Triple(1.0, q, 0.2)
            else -> Triple(1.0, 0.2, f)
        }
        return Triple((r * 255).roundToInt(), (g * 255).roundToInt(), (b * 255).roundToInt())
    }

    private suspend fun fuseStackStreaming(
        frameCount: Int,
        getFrameRgb8u: suspend (Int) -> Pair<Mat, Boolean>, // mat to shouldReleaseAfterUse
        width: Int,
        height: Int,
        options: FocusStackOptions,
        buildFocusMap: Boolean,
        onFrameDone: (Int, Int) -> Unit,
    ): Triple<Mat, FloatArray, Bitmap?> {
        val levels = choosePyramidLevels(width, height)
        val accumLap = ArrayList<Mat>(levels)
        val accumWeight = ArrayList<Mat>(levels)

        try {
            var w = width
            var h = height
            for (l in 0 until levels) {
                accumLap.add(Mat.zeros(h, w, CvType.CV_32FC3))
                accumWeight.add(Mat.zeros(h, w, CvType.CV_32F))
                w = ceil(w / 2.0).toInt()
                h = ceil(h / 2.0).toInt()
            }

            var dmapWinners: ShortArray? = null
            var dmapWinnerCounts: IntArray? = null
            val totalPasses = if (options.algorithm == FocusAlgorithm.DMAP) frameCount * 2 else frameCount
            var donePasses = 0

            val bestFineEnergy = if (buildFocusMap && options.algorithm == FocusAlgorithm.PYRAMID) {
                FloatArray(width * height)
            } else null
            val bestFrameIndex = if (buildFocusMap) ShortArray(width * height) else null

            if (options.algorithm == FocusAlgorithm.DMAP) {
                dmapWinners = ShortArray(width * height)
                val maxScore = FloatArray(width * height)
                val scoreBuf = FloatArray(width * height)

                for (i in 0 until frameCount) {
                    coroutineContext.ensureActive()
                    val (frameMat, releaseAfter) = getFrameRgb8u(i)
                    try {
                        MatScope().use { scope ->
                            val mat32 = scope.track(Mat())
                            frameMat.convertTo(mat32, CvType.CV_32FC3, 1.0 / 255.0)
                            val energy = computeLevelEnergyNative(mat32, false, scope)
                            energy.get(0, 0, scoreBuf)
                            val iShort = i.toShort()
                            for (p in scoreBuf.indices) {
                                if (scoreBuf[p] > maxScore[p]) {
                                    maxScore[p] = scoreBuf[p]
                                    dmapWinners[p] = iShort
                                }
                            }
                        }
                    } finally {
                        if (releaseAfter) frameMat.release()
                    }
                    donePasses++
                    onFrameDone(donePasses, totalPasses)
                }

                dmapWinners = applyConsistencyFilter(dmapWinners, frameCount, width, height, 2)
                dmapWinnerCounts = IntArray(frameCount)
                for (v in dmapWinners) {
                    dmapWinnerCounts[v.toInt()]++
                }
                bestFrameIndex?.let { dmapWinners.copyInto(it) }
            }

            val energyBuf = if (bestFineEnergy != null) FloatArray(width * height) else null

            for (i in 0 until frameCount) {
                coroutineContext.ensureActive()
                if (options.algorithm == FocusAlgorithm.DMAP && dmapWinnerCounts != null && dmapWinnerCounts[i] == 0) {
                    donePasses++
                    onFrameDone(donePasses, totalPasses)
                    continue
                }

                val (frameMat, releaseAfter) = getFrameRgb8u(i)
                try {
                    MatScope().use { scope ->
                        val mat32 = scope.track(Mat())
                        frameMat.convertTo(mat32, CvType.CV_32FC3, 1.0 / 255.0)
                        val (gauss, lap) = buildLaplacianPyramid(mat32, levels, scope)

                        if (options.algorithm == FocusAlgorithm.DMAP && dmapWinners != null) {
                            val maskArr = FloatArray(width * height)
                            val iShort = i.toShort()
                            for (p in maskArr.indices) {
                                if (dmapWinners[p] == iShort) maskArr[p] = 1.0f
                            }
                            val maskMat = scope.track(Mat(height, width, CvType.CV_32F).apply { put(0, 0, maskArr) })
                            val smoothMask = scope.track(Mat())
                            val k = (options.smoothRadius * 2 + 3).toDouble()
                            Imgproc.GaussianBlur(maskMat, smoothMask, Size(k, k), 2.2)

                            var wMask = smoothMask
                            for (l in 0 until levels) {
                                if (l > 0) {
                                    val down = scope.track(Mat())
                                    Imgproc.pyrDown(wMask, down)
                                    wMask = down
                                }
                                val w3 = scope.track(Mat())
                                Imgproc.cvtColor(wMask, w3, Imgproc.COLOR_GRAY2RGB)
                                val weightedLap = scope.track(Mat())
                                Core.multiply(lap[l], w3, weightedLap)
                                Core.add(accumLap[l], weightedLap, accumLap[l])
                                Core.add(accumWeight[l], wMask, accumWeight[l])
                            }
                        } else {
                            for (l in 0 until levels) {
                                val isBase = l == levels - 1
                                val energy = computeLevelEnergyNative(gauss[l], isBase, scope)

                                if (l == 0 && energyBuf != null && bestFineEnergy != null && bestFrameIndex != null) {
                                    energy.get(0, 0, energyBuf)
                                    val iShort = i.toShort()
                                    for (p in energyBuf.indices) {
                                        if (energyBuf[p] > bestFineEnergy[p]) {
                                            bestFineEnergy[p] = energyBuf[p]
                                            bestFrameIndex[p] = iShort
                                        }
                                    }
                                }

                                val power = if (isBase) 2.5 else max(4.0, 7.0 - l * 0.65)
                                val scaled = scope.track(Mat())
                                Core.multiply(energy, Scalar.all(40.0), scaled)
                                Core.add(scaled, Scalar.all(1e-6), scaled)
                                val wt = scope.track(Mat())
                                Core.pow(scaled, power, wt)

                                val w3 = scope.track(Mat())
                                Imgproc.cvtColor(wt, w3, Imgproc.COLOR_GRAY2RGB)
                                val weightedLap = scope.track(Mat())
                                Core.multiply(lap[l], w3, weightedLap)
                                Core.add(accumLap[l], weightedLap, accumLap[l])
                                Core.add(accumWeight[l], wt, accumWeight[l])
                            }
                        }
                    }
                } finally {
                    if (releaseAfter) frameMat.release()
                }

                donePasses++
                onFrameDone(donePasses, totalPasses)
            }

            MatScope().use { finalScope ->
                for (l in 0 until levels) {
                    val safeW = finalScope.track(Mat())
                    Core.add(accumWeight[l], Scalar.all(1e-6), safeW)
                    val w3 = finalScope.track(Mat())
                    Imgproc.cvtColor(safeW, w3, Imgproc.COLOR_GRAY2RGB)
                    Core.divide(accumLap[l], w3, accumLap[l])
                }

                val reconstructed = reconstructFromLaplacianPyramid(accumLap, finalScope)
                val floatRgb = FloatArray(width * height * 3)
                reconstructed.get(0, 0, floatRgb)
                for (p in floatRgb.indices) {
                    floatRgb[p] = floatRgb[p].coerceIn(0f, 1f)
                }

                val out8u3 = Mat()
                val clamped = finalScope.track(Mat(height, width, CvType.CV_32FC3).apply { put(0, 0, floatRgb) })
                clamped.convertTo(out8u3, CvType.CV_8UC3, 255.0)

                val focusMapBitmap = bestFrameIndex?.let { winners ->
                    val pixels = IntArray(width * height)
                    for (p in winners.indices) {
                        val (r, g, b) = frameIndexColor(winners[p].toInt(), frameCount)
                        pixels[p] = (0xFF shl 24) or (r shl 16) or (g shl 8) or b
                    }
                    Bitmap.createBitmap(pixels, width, height, Bitmap.Config.ARGB_8888)
                }

                return Triple(out8u3, floatRgb, focusMapBitmap)
            }
        } finally {
            accumLap.forEach { it.release() }
            accumWeight.forEach { it.release() }
        }
    }

    suspend fun runFocusStack(
        context: Context,
        frames: List<LoadedFrameItem>,
        options: FocusStackOptions,
        onProgress: (ProgressEvent) -> Unit,
    ): StackResult = withContext(Dispatchers.Default) {
        val t0 = System.currentTimeMillis()
        val frameCount = frames.size
        if (frameCount < 2) {
            throw IllegalArgumentException("Для Focus Stacking необходимо минимум 2 фотографии.")
        }

        val maxDim = if (options.quality == QualityMode.PREVIEW) options.previewMaxDim else null
        val regDecodeMaxDim = if (maxDim != null) min(768, maxDim) else 768

        var refExif: FrameExif? = null
        var refUri: Uri? = null
        var fullW = 0
        var fullH = 0
        val sizeLock = Any()

        onProgress(ProgressEvent("Выравнивание и Focus Breathing", 8))
        val alignment = AlignmentEngine.alignFocusStack(
            frameCount = frameCount,
            getSmallFrame = { i ->
                val item = frames[i]
                val decoded = ImageDecoderEngine.decodeToMatRgb(context, item.uri, item.fileName, regDecodeMaxDim)
                val targetScale = if (maxDim != null) min(1.0, maxDim.toDouble() / max(decoded.originalWidth, decoded.originalHeight)) else 1.0
                val fw = max(1, (decoded.originalWidth * targetScale).roundToInt())
                val fh = max(1, (decoded.originalHeight * targetScale).roundToInt())
                synchronized(sizeLock) {
                    if (fullW == 0) {
                        fullW = fw
                        fullH = fh
                    } else if (fw != fullW || fh != fullH) {
                        decoded.rgbMat.release()
                        throw IllegalArgumentException("Кадр #${i + 1} имеет разрешение $fw×$fh, отличное от опорного $fullW×$fullH.")
                    }
                    if (i == frameCount / 2) {
                        refExif = decoded.exif
                        refUri = item.uri
                    }
                }
                Triple(decoded.rgbMat, fw, fh)
            },
            model = options.alignment,
            onProgress = { step, total ->
                val pct = 8 + ((step.toDouble() / max(1, total)) * 28).roundToInt()
                onProgress(ProgressEvent("Выравнивание кадров", pct, "${min(step, total)} / $total"))
            },
        )

        val roi = alignment.commonROI
        val memPlan = MemoryPlanner.assessMemoryPlan(context, roi.width, roi.height, frameCount)
        if (memPlan.warning != null) {
            onProgress(ProgressEvent("Оценка памяти", 37, memPlan.warning))
        }

        val cacheBudget = when {
            memPlan.totalRamGb >= 9.5 -> 700_000_000L
            memPlan.totalRamGb >= 7.5 -> 450_000_000L
            else -> 180_000_000L
        }
        val canCacheAll = roi.width.toLong() * roi.height.toLong() * 3L * frameCount <= cacheBudget
        val alignedCache = if (canCacheAll) arrayOfNulls<Mat>(frameCount) else null
        var referenceMat: Mat? = null

        suspend fun getAlignedRoiMat(i: Int): Mat {
            if (i == alignment.referenceIndex && referenceMat != null) return referenceMat!!
            alignedCache?.get(i)?.let { return it }

            val item = frames[i]
            val decoded = ImageDecoderEngine.decodeToMatRgb(context, item.uri, item.fileName, maxDim)
            val warped = try {
                AlignmentEngine.warpMatToCommonROI(decoded.rgbMat, alignment.matrices[i], fullW, fullH, roi)
            } finally {
                decoded.rgbMat.release()
            }
            if (i == alignment.referenceIndex) referenceMat = warped
            if (alignedCache != null) alignedCache[i] = warped
            return warped
        }

        try {
            getAlignedRoiMat(alignment.referenceIndex)
            val croppedPx = fullW.toLong() * fullH - roi.width.toLong() * roi.height
            val croppedPct = ((croppedPx.toDouble() / max(1L, fullW.toLong() * fullH)) * 100.0 * 10).roundToInt() / 10.0

            val (outMat, floatRgb, focusMapBmp) = if (!memPlan.useTiling) {
                fuseStackStreaming(
                    frameCount = frameCount,
                    getFrameRgb8u = { i ->
                        val m = getAlignedRoiMat(i)
                        val shouldRelease = alignedCache == null && i != alignment.referenceIndex
                        m to shouldRelease
                    },
                    width = roi.width,
                    height = roi.height,
                    options = options,
                    buildFocusMap = true,
                    onFrameDone = { done, total ->
                        val stage = if (options.algorithm == FocusAlgorithm.DMAP) {
                            "Построение карты резкости"
                        } else {
                            "Пирамидальное слияние резкости"
                        }
                        onProgress(ProgressEvent(stage, 40 + ((done.toDouble() / max(1, total)) * 56).roundToInt(), "Проход $done из $total"))
                    },
                )
            } else {
                val tiles = MemoryPlanner.buildTileGrid(roi.width, roi.height, memPlan.tileSize, memPlan.overlap)
                val outFloatAccum = FloatArray(roi.width * roi.height * 3)
                val outWeightAccum = FloatArray(roi.width * roi.height)
                val avgTileBytes = if (tiles.isNotEmpty()) {
                    tiles.sumOf { it.padWidth.toLong() * it.padHeight * 3L } / tiles.size
                } else 4_000_000L
                val batchSize = max(1, min(tiles.size, (memPlan.maxBatchBytes / max(1L, avgTileBytes * frameCount)).toInt()))
                var doneTiles = 0

                for (start in tiles.indices step batchSize) {
                    val batch = tiles.subList(start, min(tiles.size, start + batchSize))
                    val batchPatches = Array(batch.size) { arrayOfNulls<Mat>(frameCount) }
                    try {
                        for (i in 0 until frameCount) {
                            coroutineContext.ensureActive()
                            val frameRoi = getAlignedRoiMat(i)
                            for (b in batch.indices) {
                                batchPatches[b][i] = MemoryPlanner.extractTileRgb(frameRoi, batch[b])
                            }
                            if (alignedCache == null && i != alignment.referenceIndex) {
                                frameRoi.release()
                            }
                        }
                        for (b in batch.indices) {
                            coroutineContext.ensureActive()
                            val tile = batch[b]
                            val (tileOut, tileFloat, _) = fuseStackStreaming(
                                frameCount = frameCount,
                                getFrameRgb8u = { idx -> batchPatches[b][idx]!! to false },
                                width = tile.padWidth,
                                height = tile.padHeight,
                                options = options,
                                buildFocusMap = false,
                                onFrameDone = { _, _ -> },
                            )
                            batchPatches[b].forEach { it?.release() }
                            batchPatches[b].fill(null)
                            try {
                                MemoryPlanner.blendTileIntoOutput(
                                    tileOut, tileFloat, tile,
                                    roi.width, roi.height,
                                    outFloatAccum, outWeightAccum, memPlan.overlap,
                                )
                            } finally {
                                tileOut.release()
                            }
                            doneTiles++
                            onProgress(ProgressEvent("Потоковое тайловое слияние", 42 + ((doneTiles.toDouble() / tiles.size) * 56).roundToInt(), "Тайл $doneTiles из ${tiles.size}"))
                        }
                    } finally {
                        batchPatches.forEach { row -> row.forEach { it?.release() } }
                    }
                }
                val (finalMat, finalFloat) = MemoryPlanner.finalizeTiledAccumulators(outFloatAccum, outWeightAccum, roi.width, roi.height)
                Triple(finalMat, finalFloat, null)
            }

            onProgress(ProgressEvent("Формирование результата", 99))
            val resultBmp = ImageDecoderEngine.matRgbToBitmap(outMat)
            outMat.release()
            val refBmp = ImageDecoderEngine.matRgbToBitmap(referenceMat!!)

            StackResult(
                width = roi.width,
                height = roi.height,
                resultBitmap = resultBmp,
                referenceBitmap = refBmp,
                focusMapBitmap = focusMapBmp,
                floatRgb = floatRgb,
                cropInfo = CropInfo(fullW, fullH, roi, croppedPct),
                tiled = memPlan.useTiling,
                elapsedMs = System.currentTimeMillis() - t0,
                cpuThreadsUsed = memPlan.cores,
                exif = refExif,
                sourceUri = refUri,
            )
        } finally {
            alignedCache?.forEach { it?.release() }
            referenceMat?.let { m ->
                if (alignedCache?.contains(m) != true) m.release()
            }
        }
    }
}
