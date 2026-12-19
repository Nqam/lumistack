package com.lumistack.app.engine

import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.roundToInt

/**
 * Uncompressed 16-bit/channel (48-bit RGB) Little-Endian Baseline TIFF encoder.
 * Exact port of src/engine/tiff16.ts.
 */
object Tiff16Encoder {

    fun encodeTiff16Rgb(
        width: Int,
        height: Int,
        floatRgb: FloatArray?,
        fallbackRgb8u: ByteArray? = null,
    ): ByteArray {
        val pixelCount = width * height
        val expectedLen = pixelCount * 3
        val dataByteLength = expectedLen * 2
        val tagCount = 13
        val headerSize = 8
        val ifdSize = 2 + tagCount * 12 + 4
        val extraOffset = headerSize + ifdSize
        val extraSize = 6 + 16 // BitsPerSample (3*2) + X/YResolution (2*8)
        val pixelOffset = extraOffset + extraSize
        val totalSize = pixelOffset + dataByteLength

        val buf = ByteBuffer.allocate(totalSize).order(ByteOrder.LITTLE_ENDIAN)

        // Header: "II" + 42 + IFD offset (8)
        buf.put('I'.code.toByte())
        buf.put('I'.code.toByte())
        buf.putShort(42)
        buf.putInt(8)

        fun writeTag(tag: Int, type: Int, count: Int, valueOrOffset: Int) {
            buf.putShort(tag.toShort())
            buf.putShort(type.toShort())
            buf.putInt(count)
            buf.putInt(valueOrOffset)
        }

        val bitsOffset = extraOffset
        val xResOffset = extraOffset + 6
        val yResOffset = extraOffset + 14

        buf.putShort(tagCount.toShort())
        writeTag(256, 4, 1, width) // ImageWidth
        writeTag(257, 4, 1, height) // ImageLength
        writeTag(258, 3, 3, bitsOffset) // BitsPerSample [16, 16, 16]
        writeTag(259, 3, 1, 1) // Compression: None
        writeTag(262, 3, 1, 2) // PhotometricInterpretation: RGB
        writeTag(273, 4, 1, pixelOffset) // StripOffsets
        writeTag(277, 3, 1, 3) // SamplesPerPixel
        writeTag(278, 4, 1, height) // RowsPerStrip
        writeTag(279, 4, 1, dataByteLength) // StripByteCounts
        writeTag(282, 5, 1, xResOffset) // XResolution
        writeTag(283, 5, 1, yResOffset) // YResolution
        writeTag(284, 3, 1, 1) // PlanarConfiguration: Chunky
        writeTag(296, 3, 1, 2) // ResolutionUnit: Inch
        buf.putInt(0) // Next IFD = 0

        // Extra values
        buf.putShort(16)
        buf.putShort(16)
        buf.putShort(16)
        buf.putInt(300)
        buf.putInt(1)
        buf.putInt(300)
        buf.putInt(1)

        if (floatRgb != null && floatRgb.size >= expectedLen) {
            for (i in 0 until expectedLen) {
                val c = floatRgb[i].coerceIn(0f, 1f)
                val v = (c * 65535.0f).roundToInt().coerceIn(0, 65535)
                buf.putShort(v.toShort())
            }
        } else if (fallbackRgb8u != null && fallbackRgb8u.size >= expectedLen) {
            for (i in 0 until expectedLen) {
                val b = fallbackRgb8u[i].toInt() and 0xFF
                val v = b * 257
                buf.putShort(v.toShort())
            }
        }

        return buf.array()
    }
}
