package com.lumistack.app.engine

import android.content.Context
import android.net.Uri
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.Size
import org.opencv.imgproc.Imgproc
import kotlin.coroutines.coroutineContext
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt

object HdrMergeEngine {

    private val SRGB_TO_LINEAR = FloatArray(256) { i ->
        val c = i / 255.0
        if (c <= 0.04045) (c / 12.92).toFloat() else ((c + 0.055) / 1.055).pow(2.4).toFloat()
    }

    private val WELL_EXPOSED_LUT = FloatArray(256) { i ->
        val c = i / 255.0
        val twoSigmaSq = 2.0 * 0.18 * 0.18
        exp(-((c - 0.5).pow(2.0)) / twoSigmaSq).toFloat()
    }

    private fun linearToSrgb(v: Float): Float {
        val c = v.coerceIn(0f, 1f)
        return if (c <= 0.0031308f) 12.92f * c else (1.055 * c.toDouble().pow(1.0 / 2.4) - 0.055).toFloat()
    }

    private fun smoothstep(edge0: Float, edge1: Float, x: Float): Float {
        val t = ((x - edge0) / (edge1 - edge0)).coerceIn(0f, 1f)
        return t * t * (3f - 2f * t)
    }

    private data class GlobalHdrStats(
        val calibratedEvs: DoubleArray,
        val globalKey: Float,
    )

    private fun computeGlobalHdrStats(
        smallFramesRgb: List<Mat>,
        rawEvs: DoubleArray,
        refIdx: Int,
    ): GlobalHdrStats {
        val k = smallFramesRgb.size
        val refMat = smallFramesRgb[refIdx]
        val n = refMat.rows() * refMat.cols()
        val framesBytes = Array(k) { i ->
            ByteArray(n * 3).also { smallFramesRgb[i].get(0, 0, it) }
        }
        val refBytes = framesBytes[refIdx]
        val refRawEv = rawEvs[refIdx]
        val calibratedEvs = DoubleArray(k)
        calibratedEvs[refIdx] = 0.0

        val step = max(1, n / 12000)
        for (i in 0 until k) {
            if (i == refIdx) continue
            val cur = framesBytes[i]
            val ratios = ArrayList<Double>(2048)
            var p = 0
            while (p < n) {
                val o = p * 3
                val rR = refBytes[o].toInt() and 0xFF
                val rG = refBytes[o + 1].toInt() and 0xFF
                val rB = refBytes[o + 2].toInt() and 0xFF
                val cR = cur[o].toInt() and 0xFF
                val cG = cur[o + 1].toInt() and 0xFF
                val cB = cur[o + 2].toInt() and 0xFF

                val rMax = max(rR, max(rG, rB))
                val rMin = min(rR, min(rG, rB))
                val cMax = max(cR, max(cG, cB))
                val cMin = min(cR, min(cG, cB))

                if (rMin > 30 && rMax < 225 && cMin > 25 && cMax < 230) {
                    val rL = 0.2126f * SRGB_TO_LINEAR[rR] + 0.7152f * SRGB_TO_LINEAR[rG] + 0.0722f * SRGB_TO_LINEAR[rB]
                    val cL = 0.2126f * SRGB_TO_LINEAR[cR] + 0.7152f * SRGB_TO_LINEAR[cG] + 0.0722f * SRGB_TO_LINEAR[cB]
                    if (rL > 1e-3f && cL > 1e-3f) {
                        ratios.add(ln((cL / rL).toDouble()) / ln(2.0))
                    }
                }
                p += step
            }

            val exifDelta = rawEvs[i] - refRawEv
            if (ratios.size >= 40) {
                ratios.sort()
                val medianEv = ratios[ratios.size / 2]
                calibratedEvs[i] = medianEv.coerceIn(exifDelta - 1.2, exifDelta + 1.2)
            } else {
                calibratedEvs[i] = exifDelta
            }
        }

        val sampleStep = max(1, n / 32000)
        var logSum = 0.0
        var count = 0
        var p = 0
        while (p < n) {
            val o = p * 3
            var lumAcc = 0.0
            var wAcc = 0.0
            for (i in 0 until k) {
                val b = framesBytes[i]
                val r8 = b[o].toInt() and 0xFF
                val g8 = b[o + 1].toInt() and 0xFF
                val b8 = b[o + 2].toInt() and 0xFF
                val maxC = max(r8, max(g8, b8)) / 255.0f
                val minC = min(r8, min(g8, b8)) / 255.0f
                val mid = ((r8 + g8 + b8) / 3).coerceIn(0, 255)
                var w = WELL_EXPOSED_LUT[mid]
                if (i > 0) w *= smoothstep(0.96f, 0.78f, maxC)
                if (i < k - 1) w *= smoothstep(0.02f, 0.12f, minC)
                w = max(1e-5f, w)

                val invExp = 2.0.pow(-calibratedEvs[i])
                val lum = (0.2126 * SRGB_TO_LINEAR[r8] + 0.7152 * SRGB_TO_LINEAR[g8] + 0.0722 * SRGB_TO_LINEAR[b8]) * invExp
                lumAcc += lum * w
                wAcc += w
            }
            val lumVal = lumAcc / max(1e-5, wAcc)
            logSum += ln(1e-4 + lumVal)
            count++
            p += sampleStep
        }

        val logAvg = exp(logSum / max(1, count))
        val globalKey = (0.24 / max(1e-3, logAvg)).toFloat()
        return GlobalHdrStats(calibratedEvs, globalKey)
    }

    private suspend fun mergeLinearHdr(
        framesRgb: List<Mat>,
        stats: GlobalHdrStats,
        refIdx: Int,
        width: Int,
        height: Int,
        options: HdrMergeOptions,
    ): Pair<Mat, FloatArray> = coroutineScope {
        val n = width * height
        val k = framesRgb.size
        val evs = stats.calibratedEvs
        val refEv = evs[refIdx]
        val cores = Runtime.getRuntime().availableProcessors().coerceIn(2, 8)

        val framesBytes = Array(k) { i ->
            ByteArray(n * 3).also { framesRgb[i].get(0, 0, it) }
        }
        val refBytes = framesBytes[refIdx]

        val radiance = FloatArray(n * 3)
        val weightSum = FloatArray(n)
        val chunk = max(1, (n + cores - 1) / cores)

        // Parallel 32-bit Linear Radiance accumulation + Ghost Removal across CPU cores
        (0 until cores).map { c ->
            async(Dispatchers.Default) {
                val from = c * chunk
                val to = min(n, from + chunk)
                for (i in 0 until k) {
                    val bytes = framesBytes[i]
                    val relEv = evs[i] - refEv
                    val invExposure = 2.0.pow(-relEv).toFloat()
                    val isDarkest = i == 0
                    val isBrightest = i == k - 1
                    val doGhost = options.ghostRemoval && i != refIdx

                    for (p in from until to) {
                        val p3 = p * 3
                        val r8 = bytes[p3].toInt() and 0xFF
                        val g8 = bytes[p3 + 1].toInt() and 0xFF
                        val b8 = bytes[p3 + 2].toInt() and 0xFF

                        val maxC = max(r8, max(g8, b8)) / 255.0f
                        val minC = min(r8, min(g8, b8)) / 255.0f
                        val midIdx = ((r8 + g8 + b8) / 3).coerceIn(0, 255)

                        var w = WELL_EXPOSED_LUT[midIdx]
                        if (!isDarkest) w *= smoothstep(0.94f, 0.70f, maxC)
                        if (!isBrightest) w *= smoothstep(0.02f, 0.12f, minC)
                        w = max(1e-5f, w)

                        if (doGhost) {
                            val rr = refBytes[p3].toInt() and 0xFF
                            val rg = refBytes[p3 + 1].toInt() and 0xFF
                            val rb = refBytes[p3 + 2].toInt() and 0xFF
                            val rL = (0.2126f * rr + 0.7152f * rg + 0.0722f * rb) / 255.0f
                            val fL = (0.2126f * r8 + 0.7152f * g8 + 0.0722f * b8) / 255.0f
                            if (rL <= 0.90f && rL >= 0.07f && fL <= 0.94f && fL >= 0.04f) {
                                val rLin = 0.2126f * SRGB_TO_LINEAR[rr] + 0.7152f * SRGB_TO_LINEAR[rg] + 0.0722f * SRGB_TO_LINEAR[rb]
                                val fLinNorm = (0.2126f * SRGB_TO_LINEAR[r8] + 0.7152f * SRGB_TO_LINEAR[g8] + 0.0722f * SRGB_TO_LINEAR[b8]) * invExposure
                                val diff = abs(rLin - fLinNorm) / max(0.05f, rLin + fLinNorm)
                                if (diff >= 0.32f) {
                                    val t = min(1.0f, (diff - 0.32f) / 0.45f)
                                    w *= max(0.05f, 1.0f - t * t)
                                }
                            }
                        }

                        radiance[p3] += SRGB_TO_LINEAR[r8] * invExposure * w
                        radiance[p3 + 1] += SRGB_TO_LINEAR[g8] * invExposure * w
                        radiance[p3 + 2] += SRGB_TO_LINEAR[b8] * invExposure * w
                        weightSum[p] += w
                    }
                }
            }
        }.awaitAll()

        val lumArr = FloatArray(n)
        val logLumArr = FloatArray(n)
        val key = stats.globalKey

        (0 until cores).map { c ->
            async(Dispatchers.Default) {
                val from = c * chunk
                val to = min(n, from + chunk)
                for (p in from until to) {
                    val p3 = p * 3
                    val invW = if (weightSum[p] > 0f) 1.0f / weightSum[p] else 1.0f
                    val r = radiance[p3] * invW
                    val g = radiance[p3 + 1] * invW
                    val b = radiance[p3 + 2] * invW
                    radiance[p3] = r
                    radiance[p3 + 1] = g
                    radiance[p3 + 2] = b
                    val lum = max(1e-5f, (0.2126f * r + 0.7152f * g + 0.0722f * b) * key)
                    lumArr[p] = lum
                    logLumArr[p] = log10(lum + 1e-4f)
                }
            }
        }.awaitAll()

        // Native OpenCV C++ Bilateral Base/Detail separation on downscaled log-luminance
        val baseLogArr = FloatArray(n)
        MatScope().use { scope ->
            val logMat = scope.track(Mat(height, width, CvType.CV_32F).apply { put(0, 0, logLumArr) })
            val smallW = max(16, (width / 2.0).roundToInt())
            val smallH = max(16, (height / 2.0).roundToInt())
            val smallLog = scope.track(Mat())
            Imgproc.resize(logMat, smallLog, Size(smallW.toDouble(), smallH.toDouble()), 0.0, 0.0, Imgproc.INTER_AREA)

            val smallBase = scope.track(Mat())
            Imgproc.bilateralFilter(smallLog, smallBase, 9, 0.35, 10.0)

            val upBase = scope.track(Mat())
            Imgproc.resize(smallBase, upBase, Size(width.toDouble(), height.toDouble()), 0.0, 0.0, Imgproc.INTER_LINEAR)
            upBase.get(0, 0, baseLogArr)
        }

        val strength = options.toneStrength.coerceIn(0f, 1f)
        val satControl = options.saturation.coerceIn(0.75f, 1.5f)
        val shadowSlope = 1.0f - 0.42f * strength
        val highlightSlope = max(0.26f, 0.72f - 0.46f * strength)
        val detailBoost = 1.0f + 0.16f * strength

        val floatRgb = FloatArray(n * 3)
        val outBytes = ByteArray(n * 3)

        // Parallelized Lightroom-style Bilateral Tone Mapping + Highlight Rolloff
        (0 until cores).map { c ->
            async(Dispatchers.Default) {
                val from = c * chunk
                val to = min(n, from + chunk)
                for (p in from until to) {
                    val p3 = p * 3
                    val lum = lumArr[p]
                    val logL = logLumArr[p]
                    val base = baseLogArr[p]
                    val detail = logL - base

                    val compressedBase = if (base > 0f) base * highlightSlope else base * shadowSlope
                    val outLogL = compressedBase + detail * detailBoost
                    val compressedL = max(0f, 10.0.pow(outLogL.toDouble()).toFloat() - 1e-4f)
                    val mappedL = compressedL / (1.0f + 1.05f * compressedL)

                    val rRatio = (radiance[p3] * key) / lum
                    val gRatio = (radiance[p3 + 1] * key) / lum
                    val bRatio = (radiance[p3 + 2] * key) / lum

                    var tr = mappedL * rRatio
                    var tg = mappedL * gRatio
                    var tb = mappedL * bRatio

                    val lOut = 0.2126f * tr + 0.7152f * tg + 0.0722f * tb
                    val highDesat = if (lOut > 0.65f) {
                        1.0f - 0.65f * smoothstep(0.65f, 0.96f, min(0.96f, lOut))
                    } else 1.0f
                    val effSat = satControl * highDesat

                    tr = lOut + (tr - lOut) * effSat
                    tg = lOut + (tg - lOut) * effSat
                    tb = lOut + (tb - lOut) * effSat

                    if (tr > 0.88f) tr = 0.88f + (tr - 0.88f) / (1.0f + (tr - 0.88f) * 6.0f)
                    if (tg > 0.88f) tg = 0.88f + (tg - 0.88f) / (1.0f + (tg - 0.88f) * 6.0f)
                    if (tb > 0.88f) tb = 0.88f + (tb - 0.88f) / (1.0f + (tb - 0.88f) * 6.0f)

                    val sr = linearToSrgb(tr)
                    val sg = linearToSrgb(tg)
                    val sb = linearToSrgb(tb)

                    floatRgb[p3] = sr
                    floatRgb[p3 + 1] = sg
                    floatRgb[p3 + 2] = sb
                    outBytes[p3] = (sr * 255f).roundToInt().coerceIn(0, 255).toByte()
                    outBytes[p3 + 1] = (sg * 255f).roundToInt().coerceIn(0, 255).toByte()
                    outBytes[p3 + 2] = (sb * 255f).roundToInt().coerceIn(0, 255).toByte()
                }
            }
        }.awaitAll()

        val outMat = Mat(height, width, CvType.CV_8UC3)
        outMat.put(0, 0, outBytes)
        outMat to floatRgb
    }

    suspend fun runHdrMerge(
        context: Context,
        frames: List<LoadedFrameItem>,
        options: HdrMergeOptions,
        onProgress: (ProgressEvent) -> Unit,
    ): StackResult = withContext(Dispatchers.Default) {
        val t0 = System.currentTimeMillis()
        val frameCount = frames.size
        if (frameCount < 2) {
            throw IllegalArgumentException("Для HDR необходимо минимум 2 фотографии.")
        }

        val maxDim = if (options.quality == QualityMode.PREVIEW) options.previewMaxDim else null
        val regDecodeMaxDim = if (maxDim != null) min(1024, maxDim) else 1024

        onProgress(ProgressEvent("Анализ EXIF и расчёт EV", 8))
        val rawEvs = DoubleArray(frameCount)
        val rawSmallMats = ArrayList<Mat>(frameCount)
        val rawExifs = ArrayList<FrameExif>(frameCount)
        var fullW = 0
        var fullH = 0

        try {
            for (i in 0 until frameCount) {
                coroutineContext.ensureActive()
                val item = frames[i]
                val decoded = ImageDecoderEngine.decodeToMatRgb(context, item.uri, item.fileName, regDecodeMaxDim)
                val targetScale = if (maxDim != null) min(1.0, maxDim.toDouble() / max(decoded.originalWidth, decoded.originalHeight)) else 1.0
                val fw = max(1, (decoded.originalWidth * targetScale).roundToInt())
                val fh = max(1, (decoded.originalHeight * targetScale).roundToInt())
                if (fullW == 0) {
                    fullW = fw
                    fullH = fh
                } else if (fw != fullW || fh != fullH) {
                    decoded.rgbMat.release()
                    throw IllegalArgumentException("Кадр #${i + 1} имеет разрешение $fw×$fh, отличное от $fullW×$fullH.")
                }
                rawEvs[i] = decoded.exif.computedEv ?: ImageDecoderEngine.estimateMeanLuminanceEv(decoded.rgbMat)
                rawSmallMats.add(decoded.rgbMat)
                rawExifs.add(decoded.exif)
            }

            val indices = (0 until frameCount).toMutableList()
            if (options.autoSortByEv) {
                indices.sortBy { rawEvs[it] }
            }
            val sortedEvs = DoubleArray(frameCount) { rawEvs[indices[it]] }
            val medianEv = sortedEvs[frameCount / 2]
            val relEvs = sortedEvs.map { ((it - medianEv) * 100.0).roundToInt() / 100.0 }
            val refSortedIdx = frameCount / 2
            val refExif = rawExifs[indices[refSortedIdx]]
            val refUri = frames[indices[refSortedIdx]].uri
            val sortedSmallMats = indices.map { rawSmallMats[it] }

            onProgress(ProgressEvent("Выравнивание кадров (Ward MTB)", 18))
            val alignment = AlignmentEngine.alignExposureStack(
                smallFrames = sortedSmallMats,
                fullWidth = fullW,
                fullHeight = fullH,
                referenceIndex = refSortedIdx,
                enabled = options.align,
                onProgress = { step, total ->
                    onProgress(ProgressEvent("Выравнивание экспозиций (MTB)", 18 + ((step.toDouble() / max(1, total)) * 22).roundToInt(), "$step / $total"))
                },
            )

            val globalStats = computeGlobalHdrStats(sortedSmallMats, sortedEvs, refSortedIdx)
            rawSmallMats.forEach { it.release() }
            rawSmallMats.clear()

            val roi = alignment.commonROI
            val memPlan = MemoryPlanner.assessMemoryPlan(context, roi.width, roi.height, frameCount)
            if (memPlan.warning != null) {
                onProgress(ProgressEvent("Контроль памяти", 41, memPlan.warning))
            }

            val cacheBudget = when {
                memPlan.totalRamGb >= 9.5 -> 700_000_000L
                memPlan.totalRamGb >= 7.5 -> 450_000_000L
                else -> 180_000_000L
            }
            val canCacheAll = roi.width.toLong() * roi.height.toLong() * 3L * frameCount <= cacheBudget
            val alignedCache = if (canCacheAll) arrayOfNulls<Mat>(frameCount) else null
            var referenceMat: Mat? = null

            suspend fun getAlignedRoiMat(sIdx: Int): Mat {
                if (sIdx == refSortedIdx && referenceMat != null) return referenceMat!!
                alignedCache?.get(sIdx)?.let { return it }

                val origIdx = indices[sIdx]
                val item = frames[origIdx]
                val decoded = ImageDecoderEngine.decodeToMatRgb(context, item.uri, item.fileName, maxDim)
                val shifted = try {
                    val (dx, dy) = alignment.shifts[sIdx]
                    AlignmentEngine.shiftMatToCommonROI(decoded.rgbMat, dx, dy, fullW, fullH, roi)
                } finally {
                    decoded.rgbMat.release()
                }
                if (sIdx == refSortedIdx) referenceMat = shifted
                if (alignedCache != null) alignedCache[sIdx] = shifted
                return shifted
            }

            try {
                getAlignedRoiMat(refSortedIdx)
                val croppedPx = fullW.toLong() * fullH - roi.width.toLong() * roi.height
                val croppedPct = ((croppedPx.toDouble() / max(1L, fullW.toLong() * fullH)) * 100.0 * 10).roundToInt() / 10.0

                val (outMat, floatRgb) = if (!memPlan.useTiling) {
                    val alignedList = ArrayList<Mat>(frameCount)
                    for (sIdx in 0 until frameCount) {
                        coroutineContext.ensureActive()
                        alignedList.add(getAlignedRoiMat(sIdx))
                        onProgress(ProgressEvent("Подготовка выровненных экспозиций", 42 + (((sIdx + 1).toDouble() / frameCount) * 16).roundToInt(), "Кадр ${sIdx + 1} из $frameCount"))
                    }
                    onProgress(ProgressEvent("Сборка 32-bit HDR и Bilateral Tone Mapping", 64))
                    val merged = mergeLinearHdr(alignedList, globalStats, refSortedIdx, roi.width, roi.height, options)
                    if (alignedCache == null) {
                        for (sIdx in 0 until frameCount) {
                            if (sIdx != refSortedIdx) alignedList[sIdx].release()
                        }
                    }
                    merged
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
                            for (sIdx in 0 until frameCount) {
                                coroutineContext.ensureActive()
                                val frameRoi = getAlignedRoiMat(sIdx)
                                for (b in batch.indices) {
                                    batchPatches[b][sIdx] = MemoryPlanner.extractTileRgb(frameRoi, batch[b])
                                }
                                if (alignedCache == null && sIdx != refSortedIdx) {
                                    frameRoi.release()
                                }
                            }
                            for (b in batch.indices) {
                                coroutineContext.ensureActive()
                                val tile = batch[b]
                                val tileList = batchPatches[b].map { it!! }
                                val (tileOut, tileFloat) = mergeLinearHdr(tileList, globalStats, refSortedIdx, tile.padWidth, tile.padHeight, options)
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
                                onProgress(ProgressEvent("Потоковая тайловая HDR-сборка", 45 + ((doneTiles.toDouble() / tiles.size) * 53).roundToInt(), "Тайл $doneTiles из ${tiles.size}"))
                            }
                        } finally {
                            batchPatches.forEach { row -> row.forEach { it?.release() } }
                        }
                    }
                    MemoryPlanner.finalizeTiledAccumulators(outFloatAccum, outWeightAccum, roi.width, roi.height)
                }

                onProgress(ProgressEvent("Готово", 100))
                val resultBmp = ImageDecoderEngine.matRgbToBitmap(outMat)
                outMat.release()
                val refBmp = ImageDecoderEngine.matRgbToBitmap(referenceMat!!)

                StackResult(
                    width = roi.width,
                    height = roi.height,
                    resultBitmap = resultBmp,
                    referenceBitmap = refBmp,
                    floatRgb = floatRgb,
                    cropInfo = CropInfo(fullW, fullH, roi, croppedPct),
                    tiled = memPlan.useTiling,
                    elapsedMs = System.currentTimeMillis() - t0,
                    cpuThreadsUsed = memPlan.cores,
                    sortedOrder = indices,
                    evValues = relEvs,
                    exif = refExif,
                    sourceUri = refUri,
                )
            } finally {
                alignedCache?.forEach { it?.release() }
                referenceMat?.let { m ->
                    if (alignedCache?.contains(m) != true) m.release()
                }
            }
        } finally {
            rawSmallMats.forEach { try { it.release() } catch (_: Throwable) {} }
        }
    }
}
