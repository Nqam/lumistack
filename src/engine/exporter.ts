import piexif from 'piexifjs';
import { encodeTiff16Rgb } from './tiff16';
import type { FrameExif } from './types';

export type ExportFormat = 'jpeg' | 'png' | 'tiff16';

export interface ExportOutput {
  blob: Blob;
  fileName: string;
  mimeType: string;
  exifPreserved: boolean;
  exifNotice: string;
}

/**
 * Builds an output filename base from the first/last source photo numbers + mode suffix.
 * Example: ['DSCF0101.JPG', ..., 'DSCF0110.JPG'] -> 'DSCF0101-0110_focus_stacked'.
 */
export function buildOutputBaseName(fileNames: string[], mode: 'focus' | 'hdr'): string {
  const suffix = mode === 'focus' ? '_focus_stacked' : '_hdr';
  const sanitize = (s: string) => s.replace(/[\\/:*?"<>|]+/g, '_').trim();
  const stripExt = (name: string) => {
    const idx = name.lastIndexOf('.');
    return idx > 0 ? name.slice(0, idx) : name;
  };

  if (!fileNames || fileNames.length === 0) {
    return `lumistack${suffix}`;
  }

  const firstStem = sanitize(stripExt(fileNames[0]));
  const lastStem = sanitize(stripExt(fileNames[fileNames.length - 1]));

  if (!firstStem) return `lumistack${suffix}`;
  if (fileNames.length === 1) return `${firstStem}${suffix}`;

  const m1 = firstStem.match(/^(.*?)(\d+)$/);
  const m2 = lastStem.match(/^(.*?)(\d+)$/);
  if (m1 && m2 && m1[1].toLowerCase() === m2[1].toLowerCase() && m1[2] !== m2[2]) {
    return `${m1[1]}${m1[2]}-${m2[2]}${suffix}`;
  }

  return `${firstStem}${suffix}`;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function injectExifIntoJpeg(jpegBytes: Uint8Array, sourceJpegDataUrl?: string, exifMeta?: FrameExif): {
  bytes: Uint8Array;
  preserved: boolean;
} {
  try {
    const outDataUrl = 'data:image/jpeg;base64,' + uint8ToBase64(jpegBytes);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let exifObj: any = { '0th': {}, Exif: {}, GPS: {}, Interop: {}, '1st': {} };
    let hasSource = false;

    if (sourceJpegDataUrl) {
      try {
        exifObj = piexif.load(sourceJpegDataUrl);
        hasSource = true;
      } catch {
        hasSource = false;
      }
    }

    if (!hasSource && exifMeta) {
      if (exifMeta.make) exifObj['0th'][piexif.ImageIFD.Make] = exifMeta.make;
      if (exifMeta.model) exifObj['0th'][piexif.ImageIFD.Model] = exifMeta.model;
      if (exifMeta.exposureTime) {
        const denom = Math.max(1, Math.round(1 / exifMeta.exposureTime));
        exifObj.Exif[piexif.ExifIFD.ExposureTime] =
          exifMeta.exposureTime >= 1 ? [Math.round(exifMeta.exposureTime * 10), 10] : [1, denom];
      }
      if (exifMeta.fNumber) {
        exifObj.Exif[piexif.ExifIFD.FNumber] = [Math.round(exifMeta.fNumber * 10), 10];
      }
      if (exifMeta.iso) {
        exifObj.Exif[piexif.ExifIFD.ISOSpeedRatings] = exifMeta.iso;
      }
      hasSource = Boolean(exifMeta.make || exifMeta.model || exifMeta.exposureTime || exifMeta.iso);
    }

    if (!hasSource) return { bytes: jpegBytes, preserved: false };

    // Always normalize Orientation to 1 because pixels are already upright
    exifObj['0th'][piexif.ImageIFD.Orientation] = 1;
    exifObj['0th'][piexif.ImageIFD.Software] = 'LumiStack Web';
    // Remove stale embedded thumbnail to avoid mismatch with merged photo
    delete exifObj.thumbnail;
    exifObj['1st'] = {};

    const exifStr = piexif.dump(exifObj);
    const mergedDataUrl = piexif.insert(exifStr, outDataUrl);
    const b64Part = mergedDataUrl.split(',')[1];
    return { bytes: base64ToUint8(b64Part), preserved: true };
  } catch {
    return { bytes: jpegBytes, preserved: false };
  }
}

/**
 * Exports full-resolution result without silent downscaling or hidden compression.
 */
export async function exportResultBlob(params: {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  floatRgb?: Float32Array;
  format: ExportFormat;
  jpegQuality: number; // 90..100
  baseName: string;
  sourceJpegDataUrl?: string;
  exif?: FrameExif;
}): Promise<ExportOutput> {
  const { width, height, rgba, floatRgb, format, jpegQuality, baseName, sourceJpegDataUrl, exif } = params;

  if (format === 'tiff16') {
    const tiffBytes = encodeTiff16Rgb(width, height, floatRgb, rgba);
    return {
      blob: new Blob([tiffBytes as Uint8Array<ArrayBuffer>], { type: 'image/tiff' }),
      fileName: `${baseName}_16bit.tiff`,
      mimeType: 'image/tiff',
      exifPreserved: false,
      exifNotice: 'TIFF 16-bit (48-bit RGB без сжатия) сохранён с максимальной глубиной цвета; EXIF-теги не встраиваются в базовый TIFF-контейнер.',
    };
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Не удалось создать 2D-контекст для экспорта.');
    const clamped = new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength);
    ctx.putImageData(new ImageData(clamped as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);

    if (format === 'png') {
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Ошибка кодирования PNG'))), 'image/png');
      });
      return {
        blob,
        fileName: `${baseName}.png`,
        mimeType: 'image/png',
        exifPreserved: false,
        exifNotice: 'PNG сохранён без потерь в полном разрешении; формат PNG браузера не сохраняет исходный EXIF.',
      };
    }

    // JPEG 90..100%
    const q = Math.min(1, Math.max(0.9, jpegQuality / 100));
    const rawBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Ошибка кодирования JPEG'))), 'image/jpeg', q);
    });

    const rawBytes = new Uint8Array(await rawBlob.arrayBuffer());
    const { bytes, preserved } = injectExifIntoJpeg(rawBytes, sourceJpegDataUrl, exif);

    return {
      blob: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }),
      fileName: `${baseName}.jpg`,
      mimeType: 'image/jpeg',
      exifPreserved: preserved,
      exifNotice: preserved
        ? `JPEG (${Math.round(q * 100)}%) сохранён в полном разрешении с переносом EXIF-метаданных.`
        : `JPEG (${Math.round(q * 100)}%) сохранён в полном разрешении; исходные EXIF-теги отсутствовали или не были перенесены.`,
    };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

export function canUseWebShareFiles(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.share === 'function' && typeof navigator.canShare === 'function';
}

export async function shareToMobileGallery(output: ExportOutput): Promise<'shared' | 'fallback'> {
  if (canUseWebShareFiles()) {
    try {
      const file = new File([output.blob], output.fileName, { type: output.mimeType });
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: output.fileName,
        });
        return 'shared';
      }
    } catch (err) {
      // User cancelled share sheet
      if (err instanceof DOMException && err.name === 'AbortError') {
        return 'shared';
      }
    }
  }
  downloadBlobToFiles(output);
  return 'fallback';
}

export function downloadBlobToFiles(output: ExportOutput): void {
  const url = URL.createObjectURL(output.blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = output.fileName;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
