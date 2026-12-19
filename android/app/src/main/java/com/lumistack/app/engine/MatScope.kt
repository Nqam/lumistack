package com.lumistack.app.engine

import org.opencv.core.Mat

/**
 * Deterministic native C++ heap manager for OpenCV Mat objects.
 * Releases tracked Mats in reverse allocation order inside close().
 */
class MatScope : AutoCloseable {
    private val mats = ArrayList<Mat>(16)

    fun track(mat: Mat): Mat {
        mats.add(mat)
        return mat
    }

    override fun close() {
        for (i in mats.size - 1 downTo 0) {
            try {
                mats[i].release()
            } catch (_: Throwable) {
                // Already released
            }
        }
        mats.clear()
    }
}
