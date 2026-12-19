export type AppMode = 'home' | 'focus' | 'hdr' | 'settings';

export interface FrameExif {
  make?: string;
  model?: string;
  exposureTime?: number;
  fNumber?: number;
  iso?: number;
  exposureBias?: number;
  orientation?: number;
  dateTime?: string;
  focalLength?: number;
  /** Computed relative EV = log2(N^2 / t) - log2(ISO / 100) */
  computedEv?: number;
}

export interface DecodedFrame {
  width: number;
  height: number;
  /** Original full sensor/image dimensions even when decoded with maxDim */
  originalWidth?: number;
  originalHeight?: number;
  rgba: Uint8ClampedArray;
  bitDepth: 8 | 16;
  /** Optional linear 3-channel RGB float [0..1] for 16-bit/RAW HDR */
  floatRgb?: Float32Array;
  exif: FrameExif;
  format: string;
  rawExifDataUrl?: string;
}

export type FocusAlgorithm = 'pyramid' | 'dmap';
export type AlignmentModel = 'affine' | 'homography' | 'none';
export type QualityMode = 'full' | 'preview';

export interface FocusStackOptions {
  algorithm: FocusAlgorithm;
  alignment: AlignmentModel;
  quality: QualityMode;
  previewMaxDim?: number;
  /** Sharpness smoothing radius (default 3) */
  smoothRadius?: number;
  /** Optional override for tile threshold (pixels) for testing/low-RAM */
  forceTileSize?: number;
}

export type HdrMode = 'extended';

export interface HdrMergeOptions {
  mode: HdrMode;
  autoSortByEv: boolean;
  align: boolean;
  ghostRemoval: boolean;
  /** Strength for Extended HDR local detail & shadow/highlight recovery (0..1, default 0.65) */
  toneStrength: number;
  /** Saturation boost for Extended HDR (0.8..1.5, default 1.1) */
  saturation: number;
  quality: QualityMode;
  previewMaxDim?: number;
  forceTileSize?: number;
}

export interface ProgressEvent {
  stage: string;
  percent: number;
  detail?: string;
}

export type ProgressCallback = (ev: ProgressEvent) => void;

export interface RectROI {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MemoryPlan {
  isMobile: boolean;
  isIOS: boolean;
  deviceMemoryGb: number;
  cores: number;
  safePixelBudget: number;
  useTiling: boolean;
  tileSize: number;
  overlap: number;
  warning?: string;
}

export interface StackResult {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  /** High-precision float RGB [0..1] (3 channels) for 16-bit TIFF export */
  floatRgb?: Float32Array;
  /** Optional focus index color map RGBA for Focus Stacking */
  focusMapRgba?: Uint8ClampedArray;
  /** Reference frame RGBA cropped to the exact same commonROI for before/after comparison */
  referenceRgba: Uint8ClampedArray;
  cropInfo: {
    originalWidth: number;
    originalHeight: number;
    roi: RectROI;
    croppedPercent: number;
  };
  tiled: boolean;
  elapsedMs: number;
  sortedOrder?: number[];
  evValues?: number[];
  exif?: FrameExif;
  sourceJpegDataUrl?: string;
}

export class UnsupportedRawError extends Error {
  readonly code = 'UNSUPPORTED_RAW';
  readonly fileName: string;
  constructor(fileName: string, detail: string) {
    super(
      `Не удалось декодировать RAW-файл «${fileName}» (${detail}). Попробуйте предварительно конвертировать его в Adobe DNG или 16-bit JPEG/TIFF.`
    );
    this.name = 'UnsupportedRawError';
    this.fileName = fileName;
  }
}

export class DecodeError extends Error {
  readonly fileName: string;
  constructor(fileName: string, detail: string) {
    super(`Ошибка чтения файла «${fileName}»: ${detail}`);
    this.name = 'DecodeError';
    this.fileName = fileName;
  }
}
