/**
 * Spec-compliant Baseline TIFF 6.0 Little-Endian 16-bit RGB (48-bit) uncompressed encoder.
 * Writes directly from Float32Array [0..1] (3 interleaved RGB channels) -> uint16 [0..65535].
 */
export function encodeTiff16Rgb(
  width: number,
  height: number,
  floatRgb?: Float32Array,
  fallbackRgba?: Uint8ClampedArray
): Uint8Array {
  const pixelCount = width * height;
  const imageByteLength = pixelCount * 3 * 2; // 16-bit * 3 channels

  const softwareStr = 'LumiStack Web\0';
  const entryCount = 13;
  const ifdOffset = 8;
  const ifdSize = 2 + entryCount * 12 + 4;

  // Extra data block after IFD: BitsPerSample (3x uint16 = 6 bytes), XRes (8 bytes), YRes (8 bytes), Software
  const bitsOffset = ifdOffset + ifdSize;
  const xResOffset = bitsOffset + 6;
  const yResOffset = xResOffset + 8;
  const softOffset = yResOffset + 8;
  const pixelDataOffset = Math.ceil((softOffset + softwareStr.length) / 2) * 2;

  const totalSize = pixelDataOffset + imageByteLength;
  const buffer = new ArrayBuffer(totalSize);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  // TIFF Header: Little-endian "II", magic 42, IFD0 offset = 8
  bytes[0] = 0x49;
  bytes[1] = 0x49;
  view.setUint16(2, 42, true);
  view.setUint32(4, ifdOffset, true);

  let pos = ifdOffset;
  view.setUint16(pos, entryCount, true);
  pos += 2;

  const writeTag = (tag: number, type: number, count: number, valueOrOffset: number) => {
    view.setUint16(pos, tag, true);
    view.setUint16(pos + 2, type, true);
    view.setUint32(pos + 4, count, true);
    view.setUint32(pos + 8, valueOrOffset, true);
    pos += 12;
  };

  // Tags MUST be sorted in ascending numerical order per TIFF 6.0 spec
  writeTag(256, 4, 1, width); // ImageWidth (LONG)
  writeTag(257, 4, 1, height); // ImageLength (LONG)
  writeTag(258, 3, 3, bitsOffset); // BitsPerSample = [16, 16, 16] (SHORT x 3)
  writeTag(259, 3, 1, 1); // Compression = 1 (None)
  writeTag(262, 3, 1, 2); // PhotometricInterpretation = 2 (RGB)
  writeTag(273, 4, 1, pixelDataOffset); // StripOffsets
  writeTag(277, 3, 1, 3); // SamplesPerPixel = 3
  writeTag(278, 4, 1, height); // RowsPerStrip
  writeTag(279, 4, 1, imageByteLength); // StripByteCounts
  writeTag(282, 5, 1, xResOffset); // XResolution (RATIONAL)
  writeTag(283, 5, 1, yResOffset); // YResolution (RATIONAL)
  writeTag(296, 3, 1, 2); // ResolutionUnit = 2 (Inch)
  writeTag(305, 2, softwareStr.length, softOffset); // Software (ASCII)

  // Next IFD offset = 0
  view.setUint32(pos, 0, true);

  // BitsPerSample [16, 16, 16]
  view.setUint16(bitsOffset, 16, true);
  view.setUint16(bitsOffset + 2, 16, true);
  view.setUint16(bitsOffset + 4, 16, true);

  // XResolution & YResolution = 300/1 dpi
  view.setUint32(xResOffset, 300, true);
  view.setUint32(xResOffset + 4, 1, true);
  view.setUint32(yResOffset, 300, true);
  view.setUint32(yResOffset + 4, 1, true);

  for (let i = 0; i < softwareStr.length; i++) {
    bytes[softOffset + i] = softwareStr.charCodeAt(i);
  }

  // Pixel data (16-bit LE RGB)
  let outPos = pixelDataOffset;
  if (floatRgb && floatRgb.length >= pixelCount * 3) {
    for (let i = 0; i < pixelCount * 3; i++) {
      const v = floatRgb[i];
      const clamped = v < 0 ? 0 : v > 1 ? 1 : Number.isFinite(v) ? v : 0;
      view.setUint16(outPos, Math.round(clamped * 65535), true);
      outPos += 2;
    }
  } else if (fallbackRgba) {
    for (let i = 0; i < pixelCount; i++) {
      const p4 = i * 4;
      view.setUint16(outPos, fallbackRgba[p4] * 257, true);
      view.setUint16(outPos + 2, fallbackRgba[p4 + 1] * 257, true);
      view.setUint16(outPos + 4, fallbackRgba[p4 + 2] * 257, true);
      outPos += 6;
    }
  }

  return bytes;
}
