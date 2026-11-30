import exifr from 'exifr';
import { DecodeError, UnsupportedRawError, type DecodedFrame, type FrameExif } from './types';

const RAW_EXTENSIONS = new Set([
  'dng',
  'arw',
  'sr2',
  'srf',
  'raf',
  'cr2',
  'cr3',
  'crw',
  'nef',
  'nrw',
  'orf',
  'rw2',
  'pef',
  'srw',
  '3fr',
  'fff',
  'iiq',
  'x3f',
]);

const HEIC_EXTENSIONS = new Set(['heic', 'heif', 'hif']);

export function getExtension(fileName: string): string {
  const idx = fileName.lastIndexOf('.');
  return idx >= 0 ? fileName.slice(idx + 1).toLowerCase() : '';
}

export function isRawFile(fileName: string): boolean {
  return RAW_EXTENSIONS.has(getExtension(fileName));
}

export function isHeicFile(fileName: string, mime?: string): boolean {
  if (mime && (mime.includes('heic') || mime.includes('heif'))) return true;
  return HEIC_EXTENSIONS.has(getExtension(fileName));
}

/**
 * Computes relative Exposure Value offset (higher = brighter exposure).
 * Doubling shutter speed or ISO adds +1.0 EV.
 */
export function computeExposureScore(exif: FrameExif): number | undefined {
  if (
    typeof exif.exposureTime === 'number' &&
    exif.exposureTime > 0 &&
    typeof exif.fNumber === 'number' &&
    exif.fNumber > 0
  ) {
    const iso = typeof exif.iso === 'number' && exif.iso > 0 ? exif.iso : 100;
    return Math.log2((exif.exposureTime * (iso / 100)) / (exif.fNumber * exif.fNumber));
  }
  if (typeof exif.exposureBias === 'number' && Number.isFinite(exif.exposureBias)) {
    return exif.exposureBias;
  }
  return undefined;
}

/**
 * Estimates relative brightness from RGBA pixels when EXIF exposure tags are missing.
 */
export function estimateMeanLuminanceEv(rgba: Uint8ClampedArray): number {
  const step = Math.max(1, Math.floor(rgba.length / (4 * 40000)));
  let sum = 0;
  let count = 0;
  for (let i = 0; i < rgba.length; i += 4 * step) {
    const l = (0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2]) / 255;
    sum += l;
    count++;
  }
  const mean = Math.max(1e-4, sum / Math.max(1, count));
  return Math.log2(mean);
}

/**
 * Reads EXIF metadata from any supported image file (JPEG, HEIC, TIFF, DNG/RAW).
 */
export async function readExifMetadata(file: Blob & { name?: string }): Promise<FrameExif> {
  const name = file.name ?? '';
  if (isRawFile(name)) {
    try {
      const { FlashRaw } = await import('flashraw');
      const raw = await FlashRaw.open(file);
      try {
        const m = raw.metadata;
        const exif: FrameExif = {
          make: m.camera?.make || undefined,
          model: m.camera?.model || undefined,
          exposureTime: m.exposure?.exposureTime ?? undefined,
          fNumber: m.exposure?.fNumber ?? undefined,
          iso: m.exposure?.iso ?? undefined,
          exposureBias: m.exposure?.exposureBias ?? undefined,
          orientation: m.orientation ?? undefined,
          focalLength: m.exposure?.focalLength ?? undefined,
        };
        exif.computedEv = computeExposureScore(exif);
        return exif;
      } finally {
        raw.close();
      }
    } catch {
      // Fallback to exifr if FlashRaw metadata open fails
    }
  }

  try {
    const parsed = await exifr.parse(file, {
      tiff: true,
      exif: true,
      translateValues: false,
    });
    if (!parsed) return {};
    const exif: FrameExif = {
      make: typeof parsed.Make === 'string' ? parsed.Make.trim() : undefined,
      model: typeof parsed.Model === 'string' ? parsed.Model.trim() : undefined,
      exposureTime: typeof parsed.ExposureTime === 'number' ? parsed.ExposureTime : undefined,
      fNumber: typeof parsed.FNumber === 'number' ? parsed.FNumber : undefined,
      iso: typeof parsed.ISO === 'number' ? parsed.ISO : undefined,
      exposureBias: typeof parsed.ExposureBiasValue === 'number' ? parsed.ExposureBiasValue : undefined,
      orientation: typeof parsed.Orientation === 'number' ? parsed.Orientation : undefined,
      focalLength: typeof parsed.FocalLength === 'number' ? parsed.FocalLength : undefined,
      dateTime: parsed.DateTimeOriginal ? String(parsed.DateTimeOriginal) : undefined,
    };
    exif.computedEv = computeExposureScore(exif);
    return exif;
  } catch {
    return {};
  }
}

/**
 * Generates a small UI thumbnail Blob (JPEG) without keeping full-resolution pixel buffers in RAM.
 */
export async function createThumbnailBlob(
  file: File,
  maxDim = 320
): Promise<{ thumbnailUrl: string; width: number; height: number; exif: FrameExif; format: string }> {
  const ext = getExtension(file.name);
  const exif = await readExifMetadata(file);

  if (isRawFile(file.name)) {
    try {
      const { FlashRaw } = await import('flashraw');
      const raw = await FlashRaw.open(file);
      try {
        const w = raw.metadata.width;
        const h = raw.metadata.height;
        const preview = await raw.thumbnail({ format: 'encoded' }).catch(() => null)
          ?? await raw.preview({ format: 'encoded' }).catch(() => null);

        if (preview && preview.format === 'encoded') {
          const blob = new Blob([preview.data], { type: preview.mimeType || 'image/jpeg' });
          const bmp = await createImageBitmap(blob).catch(() => null);
          if (bmp) {
            const thumbBlob = await resizeBitmapToJpegBlob(bmp, maxDim);
            bmp.close();
            return {
              thumbnailUrl: URL.createObjectURL(thumbBlob),
              width: w,
              height: h,
              exif,
              format: raw.format || ext.toUpperCase(),
            };
          }
        }
        // Fallback: quick half-size sensor decode for thumbnail
        const decoded = await raw.decode({
          output: 'rgba8',
          demosaic: 'half-size',
          tone: 'standard',
          previewFallback: false,
        });
        const thumbBlob = await rgbaToJpegBlob(decoded.data, decoded.width, decoded.height, maxDim);
        return {
          thumbnailUrl: URL.createObjectURL(thumbBlob),
          width: w,
          height: h,
          exif,
          format: raw.format || ext.toUpperCase(),
        };
      } finally {
        raw.close();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new UnsupportedRawError(file.name, msg);
    }
  }

  // Standard or HEIC
  const decoded = await decodeStandardOrHeicToRgba(file, maxDim);
  const thumbBlob = await rgbaToJpegBlob(decoded.rgba, decoded.thumbWidth, decoded.thumbHeight, maxDim);
  return {
    thumbnailUrl: URL.createObjectURL(thumbBlob),
    width: decoded.fullWidth,
    height: decoded.fullHeight,
    exif,
    format: ext ? ext.toUpperCase() : 'IMAGE',
  };
}

async function resizeBitmapToJpegBlob(bmp: ImageBitmap, maxDim: number): Promise<Blob> {
  const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D context unavailable');
  ctx.drawImage(bmp, 0, 0, w, h);
  return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.82 });
}

async function rgbaToJpegBlob(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  maxDim: number
): Promise<Blob> {
  const srcCanvas = new OffscreenCanvas(width, height);
  const sCtx = srcCanvas.getContext('2d');
  if (!sCtx) throw new Error('2D context unavailable');
  const clamped = new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength);
  sCtx.putImageData(new ImageData(clamped as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);

  const scale = Math.min(1, maxDim / Math.max(width, height));
  if (scale >= 1) {
    return srcCanvas.convertToBlob({ type: 'image/jpeg', quality: 0.82 });
  }
  const tw = Math.max(1, Math.round(width * scale));
  const th = Math.max(1, Math.round(height * scale));
  const dstCanvas = new OffscreenCanvas(tw, th);
  const dCtx = dstCanvas.getContext('2d');
  if (!dCtx) throw new Error('2D context unavailable');
  dCtx.drawImage(srcCanvas, 0, 0, tw, th);
  return dstCanvas.convertToBlob({ type: 'image/jpeg', quality: 0.82 });
}

async function decodeStandardOrHeicToRgba(
  file: Blob & { name?: string },
  resizeMaxDim?: number
): Promise<{
  rgba: Uint8ClampedArray;
  fullWidth: number;
  fullHeight: number;
  thumbWidth: number;
  thumbHeight: number;
}> {
  const name = file.name ?? 'image';
  // Try native browser decode first (handles JPEG, PNG, WebP, and HEIC on Safari/iOS)
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const fullWidth = bmp.width;
    const fullHeight = bmp.height;
    const scale = resizeMaxDim ? Math.min(1, resizeMaxDim / Math.max(fullWidth, fullHeight)) : 1;
    const w = Math.max(1, Math.round(fullWidth * scale));
    const h = Math.max(1, Math.round(fullHeight * scale));
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bmp.close();
      throw new Error('OffscreenCanvas 2D context unavailable');
    }
    ctx.drawImage(bmp, 0, 0, w, h);
    bmp.close();
    const imgData = ctx.getImageData(0, 0, w, h);
    canvas.width = 0;
    canvas.height = 0;
    return {
      rgba: imgData.data,
      fullWidth,
      fullHeight,
      thumbWidth: w,
      thumbHeight: h,
    };
  } catch (nativeErr) {
    if (!isHeicFile(name, file.type)) {
      const msg = nativeErr instanceof Error ? nativeErr.message : String(nativeErr);
      throw new DecodeError(name, msg);
    }
  }

  // Fallback for HEIC/HEIF in Chrome/Firefox/Edge via lazy-loaded libheif-js WASM
  try {
    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-ignore - ESM bundle without dedicated typings
    const mod = await import('libheif-js/libheif-wasm/libheif-bundle.mjs');
    const factory = mod.default ?? mod;
    const libheif = typeof factory === 'function' ? factory() : factory;
    const decoder = new libheif.HeifDecoder();
    const buf = new Uint8Array(await file.arrayBuffer());
    const images = decoder.decode(buf);
    if (!images || images.length === 0) {
      throw new Error('HEIC контейнер не содержит изображений');
    }
    const image = images[0];
    const fullWidth = image.get_width();
    const fullHeight = image.get_height();
    const rgbaFull = new Uint8ClampedArray(fullWidth * fullHeight * 4);

    await new Promise<void>((resolve, reject) => {
      image.display({ data: rgbaFull, width: fullWidth, height: fullHeight }, (displayData: { data: Uint8ClampedArray } | null) => {
        if (!displayData) reject(new Error('Ошибка декодирования HEIC-потока'));
        else resolve();
      });
    });

    if (resizeMaxDim && Math.max(fullWidth, fullHeight) > resizeMaxDim) {
      const scale = resizeMaxDim / Math.max(fullWidth, fullHeight);
      const w = Math.max(1, Math.round(fullWidth * scale));
      const h = Math.max(1, Math.round(fullHeight * scale));
      const srcCanvas = new OffscreenCanvas(fullWidth, fullHeight);
      const sCtx = srcCanvas.getContext('2d')!;
      sCtx.putImageData(new ImageData(rgbaFull, fullWidth, fullHeight), 0, 0);
      const dstCanvas = new OffscreenCanvas(w, h);
      const dCtx = dstCanvas.getContext('2d')!;
      dCtx.drawImage(srcCanvas, 0, 0, w, h);
      const small = dCtx.getImageData(0, 0, w, h);
      srcCanvas.width = 0;
      srcCanvas.height = 0;
      dstCanvas.width = 0;
      dstCanvas.height = 0;
      return {
        rgba: small.data,
        fullWidth,
        fullHeight,
        thumbWidth: w,
        thumbHeight: h,
      };
    }

    return {
      rgba: rgbaFull,
      fullWidth,
      fullHeight,
      thumbWidth: fullWidth,
      thumbHeight: fullHeight,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new DecodeError(name, `Не удалось декодировать HEIC: ${msg}`);
  }
}

/**
 * Decodes a full-resolution (or explicit previewMaxDim) image frame for CV/HDR processing.
 * For RAW files, ALWAYS performs genuine sensor demosaicing (never substitutes JPEG preview).
 */
export async function decodeFrame(
  file: Blob & { name?: string },
  options: {
    maxDim?: number;
    wantLinearFloat?: boolean;
  } = {}
): Promise<DecodedFrame> {
  const name = file.name ?? 'image';
  const ext = getExtension(name);
  const exif = await readExifMetadata(file);

  if (isRawFile(name)) {
    try {
      const { FlashRaw } = await import('flashraw');
      const raw = await FlashRaw.open(file);
      try {
        const demosaic = options.maxDim && options.maxDim <= 1800 ? 'half-size' : 'auto';
        const decoded = await raw.decode({
          output: 'rgba8',
          demosaic,
          highlights: 'blend',
          tone: 'standard',
          whiteBalance: 'as-shot',
          previewFallback: false,
        });

        let floatRgb: Float32Array | undefined;
        if (options.wantLinearFloat) {
          try {
            const lin = await raw.decode({
              output: 'linear-rgb',
              demosaic,
              highlights: 'reconstruct',
              whiteBalance: 'as-shot',
              previewFallback: false,
            });
            if (lin.data instanceof Float32Array) {
              floatRgb = new Float32Array(lin.data);
            }
          } catch {
            // Optional linear float failed; fallback to sRGB -> linear in HDR stage
          }
        }

        let rgba = new Uint8ClampedArray(decoded.data);
        let width = decoded.width;
        let height = decoded.height;
        const originalWidth = raw.metadata.width || decoded.width;
        const originalHeight = raw.metadata.height || decoded.height;

        if (options.maxDim && Math.max(width, height) > options.maxDim) {
          const scale = options.maxDim / Math.max(width, height);
          const nw = Math.max(1, Math.round(width * scale));
          const nh = Math.max(1, Math.round(height * scale));
          const srcCanvas = new OffscreenCanvas(width, height);
          srcCanvas.getContext('2d')!.putImageData(new ImageData(rgba, width, height), 0, 0);
          const dstCanvas = new OffscreenCanvas(nw, nh);
          const dstCtx = dstCanvas.getContext('2d')!;
          dstCtx.drawImage(srcCanvas, 0, 0, nw, nh);
          rgba = dstCtx.getImageData(0, 0, nw, nh).data;
          srcCanvas.width = 0;
          srcCanvas.height = 0;
          dstCanvas.width = 0;
          dstCanvas.height = 0;
          width = nw;
          height = nh;
          floatRgb = undefined;
        }

        return {
          width,
          height,
          originalWidth,
          originalHeight,
          rgba,
          bitDepth: 16,
          floatRgb,
          exif,
          format: raw.format || ext.toUpperCase(),
        };
      } finally {
        raw.close();
      }
    } catch (err) {
      if (err instanceof UnsupportedRawError) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      throw new UnsupportedRawError(name, msg);
    }
  }

  const decoded = await decodeStandardOrHeicToRgba(file, options.maxDim);

  // Extract raw EXIF bytes for JPEG export preservation when available
  let rawExifDataUrl: string | undefined;
  if (ext === 'jpg' || ext === 'jpeg') {
    try {
      const headSlice = await file.slice(0, Math.min(file.size, 256 * 1024)).arrayBuffer();
      const bytes = new Uint8Array(headSlice);
      let binary = '';
      for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
      rawExifDataUrl = 'data:image/jpeg;base64,' + btoa(binary);
    } catch {
      rawExifDataUrl = undefined;
    }
  }

  return {
    width: decoded.thumbWidth,
    height: decoded.thumbHeight,
    originalWidth: decoded.fullWidth,
    originalHeight: decoded.fullHeight,
    rgba: decoded.rgba,
    bitDepth: 8,
    exif,
    format: ext ? ext.toUpperCase() : 'IMAGE',
    rawExifDataUrl,
  };
}
