package com.lumistack.app

import com.lumistack.app.engine.AppMode
import com.lumistack.app.engine.ExporterEngine
import com.lumistack.app.engine.FocusStackEngine
import com.lumistack.app.engine.FrameExif
import com.lumistack.app.engine.ImageDecoderEngine
import com.lumistack.app.engine.Tiff16Encoder
import com.lumistack.app.engine.UpdateChecker
import com.lumistack.app.ui.LumiStackViewModel
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.ByteBuffer
import java.nio.ByteOrder

class EnginePureLogicTest {

    @Test
    fun buildOutputBaseName_usesRangeAndSuffix() {
        val focusName = ExporterEngine.buildOutputBaseName(
            listOf("DSCF0101.JPG", "DSCF0102.JPG", "DSCF0110.JPG"),
            AppMode.FOCUS,
        )
        assertEquals("DSCF0101-0110_focus_stacked", focusName)

        val hdrName = ExporterEngine.buildOutputBaseName(
            listOf("IMG_2041.JPG", "IMG_2043.JPG"),
            AppMode.HDR,
        )
        assertEquals("IMG_2041-2043_hdr", hdrName)

        val singleName = ExporterEngine.buildOutputBaseName(listOf("photo.png"), AppMode.FOCUS)
        assertEquals("photo_focus_stacked", singleName)
    }

    @Test
    fun encodeTiff16Rgb_writesValidLittleEndianHeaderAndSamples() {
        val floatRgb = floatArrayOf(0.0f, 0.5f, 1.0f, 0.25f, 0.75f, 0.125f)
        val bytes = Tiff16Encoder.encodeTiff16Rgb(2, 1, floatRgb)
        val bb = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)

        assertEquals('I'.code.toByte(), bytes[0])
        assertEquals('I'.code.toByte(), bytes[1])
        assertEquals(42.toShort(), bb.getShort(2))
        assertEquals(13.toShort(), bb.getShort(8))

        val pixelOffset = bb.getInt(10 + 5 * 12 + 8)
        assertEquals(0, bb.getShort(pixelOffset).toInt() and 0xFFFF)
        assertEquals(32768, bb.getShort(pixelOffset + 2).toInt() and 0xFFFF)
        assertEquals(65535, bb.getShort(pixelOffset + 4).toInt() and 0xFFFF)
    }

    @Test
    fun computeExposureScore_calculatesRelativeEv() {
        val ev0 = ImageDecoderEngine.computeExposureScore(
            FrameExif(exposureTime = 0.01, fNumber = 4.0, iso = 100),
        )!!
        val evPlus1 = ImageDecoderEngine.computeExposureScore(
            FrameExif(exposureTime = 0.02, fNumber = 4.0, iso = 100),
        )!!
        assertEquals(1.0, evPlus1 - ev0, 1e-4)
    }

    @Test
    fun naturalCompare_sortsNumericFilenamesInOrder() {
        val sorted = listOf("IMG_10.JPG", "IMG_2.JPG", "IMG_1.JPG")
            .sortedWith { a, b -> LumiStackViewModel.naturalCompare(a, b) }
        assertEquals(listOf("IMG_1.JPG", "IMG_2.JPG", "IMG_10.JPG"), sorted)
    }

    @Test
    fun mainActivity_existsInManifestPackage() {
        val cls = Class.forName("com.lumistack.app.MainActivity")
        assertEquals("com.lumistack.app.MainActivity", cls.name)
    }

    @Test
    fun updateChecker_comparesSemanticVersionsCorrectly() {
        assertTrue(UpdateChecker.isNewerVersion("v1.0.3-android", "1.0.2"))
        assertTrue(UpdateChecker.isNewerVersion("v1.1.0", "1.0.2"))
        assertEquals(false, UpdateChecker.isNewerVersion("v1.0.2-android", "1.0.2"))
        assertEquals(false, UpdateChecker.isNewerVersion("v0.9.9", "1.0.2"))
    }

    @Test
    fun consistencyFilter_removesIsolatedSpeckleWinner() = runBlocking {
        val w = 10
        val h = 10
        val winners = ShortArray(w * h) { 1 }
        winners[5 * w + 5] = 0 // isolated 1px speckle
        val filtered = FocusStackEngine.applyConsistencyFilter(winners, 3, w, h, 2)
        assertEquals(1, filtered[5 * w + 5].toInt())
        assertTrue(filtered.all { it.toInt() == 1 })
    }
}
