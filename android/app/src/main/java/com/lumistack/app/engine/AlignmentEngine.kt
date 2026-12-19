package com.lumistack.app.engine

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import java.util.concurrent.atomic.AtomicInteger
import org.opencv.calib3d.Calib3d
import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.DMatch
import org.opencv.core.Mat
import org.opencv.core.MatOfDMatch
import org.opencv.core.MatOfKeyPoint
import org.opencv.core.MatOfPoint2f
import org.opencv.core.Point
import org.opencv.core.Rect
import org.opencv.core.Size
import org.opencv.core.TermCriteria
import org.opencv.features2d.DescriptorMatcher
import org.opencv.features2d.ORB
import org.opencv.imgproc.Imgproc
import org.opencv.photo.Photo
import org.opencv.video.Video
import kotlin.coroutines.coroutineContext
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

data class FocusAlignmentResult(
    val matrices: List<DoubleArray>,
    val commonROI: RectROI,
    val referenceIndex: Int,
)

data class ExposureAlignmentResult(
    val shifts: List<Pair<Int, Int>>,
    val commonROI: RectROI,
    val referenceIndex: Int,
)

object AlignmentEngine {

    private fun makeDownscaledGray(rgbMat8u3: Mat, maxDim: Int): Pair<Mat, Double> {
        val w = rgbMat8u3.cols()
        val h = rgbMat8u3.rows()
        val grayFull = Mat()
        Imgproc.cvtColor(rgbMat8u3, grayFull, Imgproc.COLOR_RGB2GRAY)
        val scale = min(1.0, maxDim.toDouble() / max(w, h))
        if (scale >= 1.0) {
            return grayFull to 1.0
        }
        val dw = max(32, (w * scale).roundToInt())
        val dh = max(32, (h * scale).roundToInt())
        val small = Mat()
        Imgproc.resize(grayFull, small, Size(dw.toDouble(), dh.toDouble()), 0.0, 0.0, Imgproc.INTER_AREA)
        grayFull.release()
        return small to scale
    }

    private fun scaleWarpMatrixToFull(warp: DoubleArray, scale: Double): DoubleArray {
        if (abs(scale - 1.0) < 1e-6) return warp.copyOf()
        val inv = 1.0 / scale
        return doubleArrayOf(
            warp[0], warp[1], warp[2] * inv,
            warp[3], warp[4], warp[5] * inv,
            warp[6] * scale, warp[7] * scale, warp[8],
        )
    }

    fun mulMat3x3(a: DoubleArray, b: DoubleArray): DoubleArray {
        val out = DoubleArray(9)
        for (r in 0 until 3) {
            for (c in 0 until 3) {
                out[r * 3 + c] =
                    a[r * 3 + 0] * b[0 * 3 + c] +
                    a[r * 3 + 1] * b[1 * 3 + c] +
                    a[r * 3 + 2] * b[2 * 3 + c]
            }
        }
        return out
    }

    private fun isSaneWarp(m: DoubleArray, width: Int, height: Int): Boolean {
        for (v in m) {
            if (!v.isFinite()) return false
        }
        val det = m[0] * m[4] - m[1] * m[3]
        if (det < 0.88 || det > 1.14) return false
        if (abs(m[1]) > 0.12 || abs(m[3]) > 0.12) return false
        if (abs(m[2]) > width * 0.12 || abs(m[5]) > height * 0.12) return false
        if (abs(m[6]) > 1e-3 || abs(m[7]) > 1e-3) return false
        return true
    }

    private fun estimatePairwiseWarp(
        refGray: Mat,
        srcGray: Mat,
        model: AlignmentModel,
    ): DoubleArray {
        MatScope().use { scope ->
            val w = refGray.cols()
            val h = refGray.rows()
            val isHomography = model == AlignmentModel.HOMOGRAPHY
            val motionType = if (isHomography) Video.MOTION_HOMOGRAPHY else Video.MOTION_AFFINE
            val warpMat = scope.track(
                if (isHomography) Mat.eye(3, 3, CvType.CV_32F) else Mat.eye(2, 3, CvType.CV_32F)
            )
            val mask = scope.track(Mat())
            val criteria = TermCriteria(TermCriteria.COUNT + TermCriteria.EPS, 40, 5e-4)

            val refBlur = scope.track(Mat())
            val srcBlur = scope.track(Mat())
            Imgproc.GaussianBlur(refGray, refBlur, Size(5.0, 5.0), 1.5)
            Imgproc.GaussianBlur(srcGray, srcBlur, Size(5.0, 5.0), 1.5)

            try {
                val cc = Video.findTransformECC(refBlur, srcBlur, warpMat, motionType, criteria, mask, 5)
                if (cc.isFinite() && cc > 0.45) {
                    val d = FloatArray(if (isHomography) 9 else 6)
                    warpMat.get(0, 0, d)
                    val cand = if (isHomography) {
                        doubleArrayOf(
                            d[0].toDouble(), d[1].toDouble(), d[2].toDouble(),
                            d[3].toDouble(), d[4].toDouble(), d[5].toDouble(),
                            d[6].toDouble(), d[7].toDouble(), d[8].toDouble(),
                        )
                    } else {
                        doubleArrayOf(
                            d[0].toDouble(), d[1].toDouble(), d[2].toDouble(),
                            d[3].toDouble(), d[4].toDouble(), d[5].toDouble(),
                            0.0, 0.0, 1.0,
                        )
                    }
                    if (isSaneWarp(cand, w, h)) return cand
                }
            } catch (_: Throwable) {
                // Fall through to translation ECC
            }

            try {
                val transMat = scope.track(Mat.eye(2, 3, CvType.CV_32F))
                val ccTrans = Video.findTransformECC(refBlur, srcBlur, transMat, Video.MOTION_TRANSLATION, criteria, mask, 5)
                if (ccTrans.isFinite() && ccTrans > 0.45) {
                    val d = FloatArray(6)
                    transMat.get(0, 0, d)
                    val cand = doubleArrayOf(1.0, 0.0, d[2].toDouble(), 0.0, 1.0, d[5].toDouble(), 0.0, 0.0, 1.0)
                    if (isSaneWarp(cand, w, h)) return cand
                }
            } catch (_: Throwable) {
                // Fall through to ORB + RANSAC
            }

            val orb = ORB.create(800)
            val kpRef = MatOfKeyPoint()
            val kpSrc = MatOfKeyPoint()
            val desRef = scope.track(Mat())
            val desSrc = scope.track(Mat())
            val matches = MatOfDMatch()
            try {
                orb.detectAndCompute(refGray, mask, kpRef, desRef)
                orb.detectAndCompute(srcGray, mask, kpSrc, desSrc)
                val kpRefList = kpRef.toList()
                val kpSrcList = kpSrc.toList()
                if (!desRef.empty() && !desSrc.empty() && kpRefList.size >= 8 && kpSrcList.size >= 8) {
                    val matcher = DescriptorMatcher.create(DescriptorMatcher.BRUTEFORCE_HAMMING)
                    matcher.match(desSrc, desRef, matches)
                    val sorted = matches.toList().sortedBy { it.distance }.take(80)
                    if (sorted.size >= 6) {
                        val srcPts = sorted.map { kpSrcList[it.queryIdx].pt }
                        val refPts = sorted.map { kpRefList[it.trainIdx].pt }
                        val mSrc = MatOfPoint2f(*srcPts.toTypedArray())
                        val mRef = MatOfPoint2f(*refPts.toTypedArray())
                        try {
                            val H = scope.track(Calib3d.findHomography(mSrc, mRef, Calib3d.RANSAC, 3.0))
                            if (!H.empty() && H.rows() == 3 && H.cols() == 3) {
                                val Hinv = scope.track(Mat())
                                Core.invert(H, Hinv, Core.DECOMP_LU)
                                val hd = DoubleArray(9)
                                Hinv.get(0, 0, hd)
                                if (isSaneWarp(hd, w, h)) return hd
                            }
                        } finally {
                            mSrc.release()
                            mRef.release()
                        }
                    }
                }
            } catch (_: Throwable) {
                // Identity fallback
            } finally {
                kpRef.release()
                kpSrc.release()
                matches.release()
            }

            return doubleArrayOf(1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0)
        }
    }

    fun computeCommonROIFromWarps(width: Int, height: Int, inverseWarps: List<DoubleArray>): RectROI {
        var xMin = 0
        var yMin = 0
        var xMax = width
        var yMax = height

        for (w in inverseWarps) {
            val a = w[0]; val b = w[1]; val c = w[2]
            val d = w[3]; val e = w[4]; val f = w[5]
            val g = w[6]; val h = w[7]; val i = w[8]

            val capA = e * i - f * h
            val capB = -(d * i - f * g)
            val capC = d * h - e * g
            val capD = -(b * i - c * h)
            val capE = a * i - c * g
            val capF = -(a * h - b * g)
            val capG = b * f - c * e
            val capH = -(a * f - c * d)
            val capI = a * e - b * d
            val det = a * capA + b * capB + c * capC
            if (abs(det) < 1e-8) continue

            val inv = doubleArrayOf(
                capA / det, capD / det, capG / det,
                capB / det, capE / det, capH / det,
                capC / det, capF / det, capI / det,
            )
            fun mapPt(x: Double, y: Double): Pair<Double, Double> {
                val z = inv[6] * x + inv[7] * y + inv[8]
                return ((inv[0] * x + inv[1] * y + inv[2]) / z) to ((inv[3] * x + inv[4] * y + inv[5]) / z)
            }

            val tl = mapPt(0.0, 0.0)
            val tr = mapPt((width - 1).toDouble(), 0.0)
            val bl = mapPt(0.0, (height - 1).toDouble())
            val br = mapPt((width - 1).toDouble(), (height - 1).toDouble())

            xMin = max(xMin, ceil(max(tl.first, bl.first)).toInt())
            yMin = max(yMin, ceil(max(tl.second, tr.second)).toInt())
            xMax = min(xMax, floor(min(tr.first, br.first) + 1.0).toInt())
            yMax = min(yMax, floor(min(bl.second, br.second) + 1.0).toInt())
        }

        xMin = xMin.coerceIn(0, max(0, width - 16))
        yMin = yMin.coerceIn(0, max(0, height - 16))
        xMax = xMax.coerceIn(xMin + 16, width)
        yMax = yMax.coerceIn(yMin + 16, height)

        return RectROI(xMin, yMin, xMax - xMin, yMax - yMin)
    }

    suspend fun alignFocusStack(
        frameCount: Int,
        getSmallFrame: suspend (Int) -> Triple<Mat, Int, Int>, // rgbMat8u3, fullW, fullH
        model: AlignmentModel,
        onProgress: (Int, Int) -> Unit,
    ): FocusAlignmentResult = withContext(Dispatchers.Default) {
        val referenceIndex = frameCount / 2
        val identity = doubleArrayOf(1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0)

        if (model == AlignmentModel.NONE || frameCount <= 1) {
            val (mat, fw, fh) = getSmallFrame(referenceIndex)
            mat.release()
            return@withContext FocusAlignmentResult(
                matrices = List(frameCount) { identity.copyOf() },
                commonROI = RectROI(0, 0, fw, fh),
                referenceIndex = referenceIndex,
            )
        }

        val regMaxDim = 768
        val grays = arrayOfNulls<Triple<Mat, Double, Pair<Int, Int>>>(frameCount)
        try {
            val cores = Runtime.getRuntime().availableProcessors().coerceIn(2, 4)
            val sem = Semaphore(cores)
            val done = AtomicInteger(0)
            coroutineScope {
                (0 until frameCount).map { i ->
                    async(Dispatchers.IO) {
                        sem.withPermit {
                            coroutineContext.ensureActive()
                            val (rgb, fw, fh) = getSmallFrame(i)
                            val preScale = rgb.cols().toDouble() / fw.toDouble()
                            val (gray, scale) = makeDownscaledGray(rgb, regMaxDim)
                            rgb.release()
                            grays[i] = Triple(gray, preScale * scale, fw to fh)
                            onProgress(done.incrementAndGet(), frameCount * 2)
                        }
                    }
                }.awaitAll()
            }

            val matrices = Array(frameCount) { identity.copyOf() }
            for (i in referenceIndex - 1 downTo 0) {
                coroutineContext.ensureActive()
                val step = estimatePairwiseWarp(grays[i + 1]!!.first, grays[i]!!.first, model)
                val fullStep = scaleWarpMatrixToFull(step, grays[i]!!.second)
                matrices[i] = mulMat3x3(fullStep, matrices[i + 1])
                onProgress(frameCount + (referenceIndex - i), frameCount * 2)
            }
            for (i in referenceIndex + 1 until frameCount) {
                coroutineContext.ensureActive()
                val step = estimatePairwiseWarp(grays[i - 1]!!.first, grays[i]!!.first, model)
                val fullStep = scaleWarpMatrixToFull(step, grays[i]!!.second)
                matrices[i] = mulMat3x3(fullStep, matrices[i - 1])
                onProgress(frameCount + i, frameCount * 2)
            }

            val (fw, fh) = grays[referenceIndex]!!.third
            val matList = matrices.toList()
            val roi = computeCommonROIFromWarps(fw, fh, matList)
            FocusAlignmentResult(matList, roi, referenceIndex)
        } finally {
            for (g in grays) {
                try { g?.first?.release() } catch (_: Throwable) {}
            }
        }
    }

    fun warpMatToCommonROI(
        srcMat: Mat,
        inverseWarp: DoubleArray,
        fullWidth: Int,
        fullHeight: Int,
        roi: RectROI,
    ): Mat {
        val isIdentity =
            abs(inverseWarp[0] - 1.0) < 1e-5 &&
            abs(inverseWarp[1]) < 1e-5 &&
            abs(inverseWarp[2]) < 1e-2 &&
            abs(inverseWarp[3]) < 1e-5 &&
            abs(inverseWarp[4] - 1.0) < 1e-5 &&
            abs(inverseWarp[5]) < 1e-2 &&
            abs(inverseWarp[6]) < 1e-7 &&
            abs(inverseWarp[7]) < 1e-7

        if (isIdentity) {
            if (roi.x == 0 && roi.y == 0 && roi.width == fullWidth && roi.height == fullHeight) {
                return srcMat.clone()
            }
            return srcMat.submat(Rect(roi.x, roi.y, roi.width, roi.height)).clone()
        }

        val shiftT = doubleArrayOf(1.0, 0.0, roi.x.toDouble(), 0.0, 1.0, roi.y.toDouble(), 0.0, 0.0, 1.0)
        val shifted = mulMat3x3(inverseWarp, shiftT)
        val dst = Mat()
        val isAffine = abs(shifted[6]) < 1e-7 && abs(shifted[7]) < 1e-7

        if (isAffine) {
            val m = Mat(2, 3, CvType.CV_64F)
            m.put(0, 0, shifted[0], shifted[1], shifted[2], shifted[3], shifted[4], shifted[5])
            try {
                Imgproc.warpAffine(
                    srcMat,
                    dst,
                    m,
                    Size(roi.width.toDouble(), roi.height.toDouble()),
                    Imgproc.INTER_LINEAR or Imgproc.WARP_INVERSE_MAP,
                    Core.BORDER_REFLECT_101,
                )
            } finally {
                m.release()
            }
        } else {
            val m = Mat(3, 3, CvType.CV_64F)
            m.put(0, 0, *shifted)
            try {
                Imgproc.warpPerspective(
                    srcMat,
                    dst,
                    m,
                    Size(roi.width.toDouble(), roi.height.toDouble()),
                    Imgproc.INTER_LINEAR or Imgproc.WARP_INVERSE_MAP,
                    Core.BORDER_REFLECT_101,
                )
            } finally {
                m.release()
            }
        }
        return dst
    }

    suspend fun alignExposureStack(
        smallFrames: List<Mat>, // CV_8UC3
        fullWidth: Int,
        fullHeight: Int,
        referenceIndex: Int,
        enabled: Boolean,
        onProgress: (Int, Int) -> Unit,
    ): ExposureAlignmentResult = withContext(Dispatchers.Default) {
        val frameCount = smallFrames.size
        if (!enabled || frameCount <= 1) {
            return@withContext ExposureAlignmentResult(
                shifts = List(frameCount) { 0 to 0 },
                commonROI = RectROI(0, 0, fullWidth, fullHeight),
                referenceIndex = referenceIndex,
            )
        }

        val regMaxDim = 1024
        val refRgb = smallFrames[referenceIndex]
        val preScale = refRgb.cols().toDouble() / fullWidth.toDouble()
        val (refGray, scale) = makeDownscaledGray(refRgb, regMaxDim)
        val totalScale = preScale * scale
        val mtb = Photo.createAlignMTB(5, 4, false)

        val shifts = ArrayList<Pair<Int, Int>>(frameCount)
        var minX = 0
        var minY = 0
        var maxX = fullWidth
        var maxY = fullHeight

        try {
            for (i in 0 until frameCount) {
                coroutineContext.ensureActive()
                if (i == referenceIndex) {
                    shifts.add(0 to 0)
                    onProgress(i + 1, frameCount)
                    continue
                }
                val (gray, _) = makeDownscaledGray(smallFrames[i], regMaxDim)
                try {
                    val pt: Point = mtb.calculateShift(refGray, gray)
                    var dx = (pt.x / totalScale).roundToInt()
                    var dy = (pt.y / totalScale).roundToInt()
                    if (abs(dx) > fullWidth * 0.08 || abs(dy) > fullHeight * 0.08) {
                        dx = 0
                        dy = 0
                    }
                    shifts.add(dx to dy)
                    minX = max(minX, max(0, dx))
                    minY = max(minY, max(0, dy))
                    maxX = min(maxX, min(fullWidth, fullWidth + dx))
                    maxY = min(maxY, min(fullHeight, fullHeight + dy))
                } finally {
                    gray.release()
                }
                onProgress(i + 1, frameCount)
            }
        } finally {
            refGray.release()
        }

        val x0 = max(0, minX)
        val y0 = max(0, minY)
        val roi = RectROI(
            x = x0,
            y = y0,
            width = max(16, maxX - x0),
            height = max(16, maxY - y0),
        )
        ExposureAlignmentResult(shifts, roi, referenceIndex)
    }

    fun shiftMatToCommonROI(
        srcMat: Mat,
        dx: Int,
        dy: Int,
        fullWidth: Int,
        fullHeight: Int,
        roi: RectROI,
    ): Mat {
        if (dx == 0 && dy == 0) {
            if (roi.x == 0 && roi.y == 0 && roi.width == fullWidth && roi.height == fullHeight) {
                return srcMat.clone()
            }
            return srcMat.submat(Rect(roi.x, roi.y, roi.width, roi.height)).clone()
        }

        val m = Mat(2, 3, CvType.CV_64F)
        m.put(0, 0, 1.0, 0.0, (dx - roi.x).toDouble(), 0.0, 1.0, (dy - roi.y).toDouble())
        val dst = Mat()
        try {
            Imgproc.warpAffine(
                srcMat,
                dst,
                m,
                Size(roi.width.toDouble(), roi.height.toDouble()),
                Imgproc.INTER_LINEAR,
                Core.BORDER_REFLECT_101,
            )
            return dst
        } finally {
            m.release()
        }
    }
}
