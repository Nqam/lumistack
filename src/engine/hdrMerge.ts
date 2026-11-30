import {
  getOpenCV,
  MatScope,
  mat32FC3ToFloatRgb,
  mat32FC3ToRgba,
  rgbaToMat32FC3,
  type CV,
} from './cvLoader';
import { alignExposureStackFromFrames, shiftMatToCommonROI } from './alignment';
import { estimateMeanLuminanceEv } from './decoder';
import {
  assessMemoryPlan,
  buildTileGrid,
  runStreamingTiledFusion,
} from './memory';
import type {
  DecodedFrame,
  HdrMergeOptions,
  ProgressCallback,
  RectROI,
  StackResult,
} from './types';

function srgbToLinearLUT(): Float32Array {
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const c = i / 255.0;
    lut[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }
  return lut;
}

const SRGB_TO_LINEAR = srgbToLinearLUT();

const WELL_EXPOSED_LUT = (() => {
  const lut = new Float32Array(256);
  const twoSigmaSq = 2 * 0.2 * 0.2;
  for (let i = 0; i < 256; i++) {
    const c = i / 255.0;
    lut[i] = Math.exp(-((c - 0.5) ** 2) / twoSigmaSq);
  }
  return lut;
})();

function linearToSrgbChannel(v: number): number {
  const c = v < 0 ? 0 : v > 1 ? 1 : v;
  return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1.0 / 2.4) - 0.055;
}

function choosePyramidLevels(width: number, height: number): number {
  const minSide = Math.min(width, height);
  let levels = 1;
  let s = minSide;
  while (s >= 16 && levels < 7) {
    s = Math.floor(s / 2);
    levels++;
  }
  return Math.max(3, levels);
}

/**
 * Computes per-pixel ghost suppression weight [0.05..1.0] comparing exposure-normalized
 * frame brightness against the reference frame.
 */
function computeGhostWeight(
  frameRgba: Uint8ClampedArray,
  refRgba: Uint8ClampedArray,
  relEvDiff: number,
  width: number,
  height: number
): Float32Array {
  const n = width * height;
  const out = new Float32Array(n);
  const scale = Math.pow(2, -relEvDiff); // normalize frame to ref exposure

  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const rR = refRgba[o];
    const rG = refRgba[o + 1];
    const rB = refRgba[o + 2];
    const fR = frameRgba[o];
    const fG = frameRgba[o + 1];
    const fB = frameRgba[o + 2];

    const rL = (0.2126 * rR + 0.7152 * rG + 0.0722 * rB) / 255;
    const fL = (0.2126 * fR + 0.7152 * fG + 0.0722 * fB) / 255;

    if (rL > 0.93 || rL < 0.06 || fL > 0.96 || fL < 0.03) {
      out[i] = 1.0;
      continue;
    }

    const rLin = 0.2126 * SRGB_TO_LINEAR[rR] + 0.7152 * SRGB_TO_LINEAR[rG] + 0.0722 * SRGB_TO_LINEAR[rB];
    const fLinNorm =
      (0.2126 * SRGB_TO_LINEAR[fR] + 0.7152 * SRGB_TO_LINEAR[fG] + 0.0722 * SRGB_TO_LINEAR[fB]) * scale;
    const diff = Math.abs(rLin - fLinNorm) / Math.max(0.04, rLin + fLinNorm);

    if (diff < 0.28) {
      out[i] = 1.0;
    } else {
      const t = Math.min(1.0, (diff - 0.28) / 0.45);
      out[i] = Math.max(0.05, 1.0 - t * t);
    }
  }
  return out;
}

/**
 * Natural HDR via Mertens Exposure Fusion (2007) using OpenCV.js Gaussian/Laplacian pyramids
 * + optional ghost suppression. Memory-safe (streams frames with precomputed normalized weights).
 */
function mergeMertensNatural(
  cv: CV,
  framesRgba: Uint8ClampedArray[],
  evValues: number[],
  refIdx: number,
  width: number,
  height: number,
  ghostRemoval: boolean
): { rgba: Uint8ClampedArray; floatRgb: Float32Array } {
  const n = width * height;
  const k = framesRgba.length;
  const levels = choosePyramidLevels(width, height);

  // Pass 1: compute raw Mertens quality weight map per frame and accumulate sum
  const weightMaps: Float32Array[] = [];
  const weightSum = new Float32Array(n);

  for (let i = 0; i < k; i++) {
    const scope = new MatScope();
    try {
      const mat32f3 = scope.track(rgbaToMat32FC3(cv, framesRgba[i], width, height));
      const gray = scope.track(new cv.Mat());
      cv.cvtColor(mat32f3, gray, cv.COLOR_RGB2GRAY);
      const lap = scope.track(new cv.Mat());
      cv.Laplacian(gray, lap, cv.CV_32F, 3);
      const lapData: Float32Array = lap.data32F;

      const rgbData: Float32Array = mat32f3.data32F;
      const ghost =
        ghostRemoval && i !== refIdx
          ? computeGhostWeight(framesRgba[i], framesRgba[refIdx], evValues[i] - evValues[refIdx], width, height)
          : null;

      const w = new Float32Array(n);
      const srcRgba = framesRgba[i];

      for (let p = 0, p3 = 0, p4 = 0; p < n; p++, p3 += 3, p4 += 4) {
        const r = rgbData[p3];
        const g = rgbData[p3 + 1];
        const b = rgbData[p3 + 2];

        // 1. Contrast
        const contrast = Math.abs(lapData[p]);

        // 2. Saturation (std dev of R, G, B)
        const mean = (r + g + b) / 3.0;
        const sat = Math.sqrt(((r - mean) ** 2 + (g - mean) ** 2 + (b - mean) ** 2) / 3.0);

        // 3. Well-exposedness via 256-entry LUT (eliminates 3x Math.exp per pixel)
        const exposed =
          WELL_EXPOSED_LUT[srcRgba[p4]] *
          WELL_EXPOSED_LUT[srcRgba[p4 + 1]] *
          WELL_EXPOSED_LUT[srcRgba[p4 + 2]];

        const gFactor = ghost ? ghost[p] : 1.0;
        const val = (contrast + 1e-4) * (sat + 1e-2) * (exposed + 1e-4) * gFactor + 1e-12;
        w[p] = val;
        weightSum[p] += val;
      }
      weightMaps.push(w);
    } finally {
      scope.dispose();
    }
  }

  // Normalize weights so sum across frames = 1 at every pixel
  for (let i = 0; i < k; i++) {
    const w = weightMaps[i];
    for (let p = 0; p < n; p++) {
      w[p] /= weightSum[p];
    }
  }

  // Pass 2: Multi-scale Laplacian pyramid blend
  const accumLap: CV[] = [];
  try {
    let lw = width;
    let lh = height;
    for (let l = 0; l < levels; l++) {
      accumLap.push(cv.Mat.zeros(lh, lw, cv.CV_32FC3));
      lw = Math.ceil(lw / 2);
      lh = Math.ceil(lh / 2);
    }

    for (let i = 0; i < k; i++) {
      const scope = new MatScope();
      try {
        const img32 = scope.track(rgbaToMat32FC3(cv, framesRgba[i], width, height));
        const gaussImg: CV[] = [img32];
        for (let l = 1; l < levels; l++) {
          const down = scope.track(new cv.Mat());
          cv.pyrDown(gaussImg[l - 1], down);
          gaussImg.push(down);
        }

        const lapImg: CV[] = [];
        for (let l = 0; l < levels - 1; l++) {
          const up = scope.track(new cv.Mat());
          cv.pyrUp(gaussImg[l + 1], up, gaussImg[l].size());
          const diff = scope.track(new cv.Mat());
          cv.subtract(gaussImg[l], up, diff);
          lapImg.push(diff);
        }
        lapImg.push(gaussImg[levels - 1]);

        let wCur = scope.track(cv.matFromArray(height, width, cv.CV_32F, weightMaps[i]));
        for (let l = 0; l < levels; l++) {
          if (l > 0) {
            const wDown = scope.track(new cv.Mat());
            cv.pyrDown(wCur, wDown);
            wCur = wDown;
          }
          const wData: Float32Array = wCur.data32F;
          const lapData: Float32Array = lapImg[l].data32F;
          const accData: Float32Array = accumLap[l].data32F;
          for (let p = 0, p3 = 0; p < wData.length; p++, p3 += 3) {
            const wt = wData[p];
            accData[p3] += lapData[p3] * wt;
            accData[p3 + 1] += lapData[p3 + 1] * wt;
            accData[p3 + 2] += lapData[p3 + 2] * wt;
          }
        }
      } finally {
        scope.dispose();
      }
    }

    // Reconstruct
    const recScope = new MatScope();
    try {
      let current = recScope.track(accumLap[levels - 1].clone());
      for (let l = levels - 2; l >= 0; l--) {
        const up = recScope.track(new cv.Mat());
        cv.pyrUp(current, up, accumLap[l].size());
        const next = recScope.track(new cv.Mat());
        cv.add(up, accumLap[l], next);
        current = next;
      }

      return {
        rgba: mat32FC3ToRgba(cv, current),
        floatRgb: mat32FC3ToFloatRgb(current),
      };
    } finally {
      recScope.dispose();
    }
  } finally {
    for (const m of accumLap) m.delete();
  }
}

/**
 * Extended HDR: Linearizes frames by relative EV -> merges 32-bit Radiance Map
 * -> applies Filmic/Reinhard tone mapping + multi-scale local detail recovery.
 * Produces rich shadow & highlight recovery with 16-bit precision Float32 output.
 */
function mergeExtendedHdr(
  cv: CV,
  framesRgba: Uint8ClampedArray[],
  evValues: number[],
  refIdx: number,
  width: number,
  height: number,
  options: HdrMergeOptions
): { rgba: Uint8ClampedArray; floatRgb: Float32Array } {
  const n = width * height;
  const k = framesRgba.length;
  const refEv = evValues[refIdx];

  const radiance = new Float32Array(n * 3);
  const weightSum = new Float32Array(n);

  // Merge into linear HDR radiance map
  for (let i = 0; i < k; i++) {
    const rgba = framesRgba[i];
    const relEv = evValues[i] - refEv;
    const invExposure = Math.pow(2, -relEv);
    const isDarkest = i === 0;
    const isBrightest = i === k - 1;
    const ghost =
      options.ghostRemoval && i !== refIdx
        ? computeGhostWeight(rgba, framesRgba[refIdx], relEv, width, height)
        : null;

    for (let p = 0; p < n; p++) {
      const p4 = p * 4;
      const p3 = p * 3;
      const r8 = rgba[p4];
      const g8 = rgba[p4 + 1];
      const b8 = rgba[p4 + 2];

      const maxC = Math.max(r8, g8, b8) / 255.0;
      const minC = Math.min(r8, g8, b8) / 255.0;
      const mid = (r8 + g8 + b8) / (3 * 255.0);

      // Hat weight centered at 0.5, heavily penalizing clipped highlights & crushed shadows
      // unless this is the darkest (for highlights) or brightest (for shadows) frame
      let w = 1.0 - Math.abs(2.0 * mid - 1.0);
      w = Math.pow(Math.max(0.02, w), 1.5);
      if (maxC > 0.97 && !isDarkest) w = 0.001;
      if (minC < 0.03 && !isBrightest) w = 0.001;
      if (ghost) w *= ghost[p];

      radiance[p3] += SRGB_TO_LINEAR[r8] * invExposure * w;
      radiance[p3 + 1] += SRGB_TO_LINEAR[g8] * invExposure * w;
      radiance[p3 + 2] += SRGB_TO_LINEAR[b8] * invExposure * w;
      weightSum[p] += w;
    }
  }

  for (let p = 0; p < n; p++) {
    const invW = weightSum[p] > 0 ? 1.0 / weightSum[p] : 1.0;
    const p3 = p * 3;
    radiance[p3] *= invW;
    radiance[p3 + 1] *= invW;
    radiance[p3 + 2] *= invW;
  }

  // Compute log-average and 99.5% peak scene luminance for adaptive key & white point
  let logSum = 0;
  let maxLum = 0.5;
  for (let p = 0; p < n; p += 4) {
    const p3 = p * 3;
    const lum = 0.2126 * radiance[p3] + 0.7152 * radiance[p3 + 1] + 0.0722 * radiance[p3 + 2];
    logSum += Math.log(1e-4 + lum);
    if (lum > maxLum) maxLum = lum;
  }
  const logAvg = Math.exp(logSum / Math.max(1, Math.ceil(n / 4)));
  const key = 0.22 / Math.max(1e-3, logAvg);

  // Global luminance-preserving Reinhard/Filmic tone mapping with dynamic highlight headroom
  const toneMapped = new Float32Array(n * 3);
  const strength = Math.min(1, Math.max(0, options.toneStrength));
  const satBoost = Math.min(1.6, Math.max(0.7, options.saturation));
  const scaledPeak = maxLum * key;
  const whitePoint = Math.max(2.5, scaledPeak * (1.25 - 0.15 * strength));
  const whitePointSq = whitePoint * whitePoint;

  for (let p = 0; p < n; p++) {
    const p3 = p * 3;
    const r = radiance[p3] * key;
    const g = radiance[p3 + 1] * key;
    const b = radiance[p3 + 2] * key;
    const lum = Math.max(1e-5, 0.2126 * r + 0.7152 * g + 0.0722 * b);
    const lumTm = (lum * (1.0 + lum / whitePointSq)) / (1.0 + lum);
    const scale = lumTm / lum;

    // Color-preserving scaling + gentle saturation control
    let tr = r * scale;
    let tg = g * scale;
    let tb = b * scale;

    const lOut = 0.2126 * tr + 0.7152 * tg + 0.0722 * tb;
    tr = lOut + (tr - lOut) * satBoost;
    tg = lOut + (tg - lOut) * satBoost;
    tb = lOut + (tb - lOut) * satBoost;

    toneMapped[p3] = linearToSrgbChannel(tr);
    toneMapped[p3 + 1] = linearToSrgbChannel(tg);
    toneMapped[p3 + 2] = linearToSrgbChannel(tb);
  }

  // Multi-scale halo-free local contrast / detail boost via OpenCV Difference-of-Gaussians
  const scope = new MatScope();
  try {
    const tmMat = scope.track(cv.matFromArray(height, width, cv.CV_32FC3, toneMapped));
    const gray = scope.track(new cv.Mat());
    cv.cvtColor(tmMat, gray, cv.COLOR_RGB2GRAY);

    const blurFine = scope.track(new cv.Mat());
    const blurCoarse = scope.track(new cv.Mat());
    cv.GaussianBlur(gray, blurFine, new cv.Size(0, 0), 3.0);
    cv.GaussianBlur(gray, blurCoarse, new cv.Size(0, 0), 18.0);

    const gData: Float32Array = gray.data32F;
    const bfData: Float32Array = blurFine.data32F;
    const bcData: Float32Array = blurCoarse.data32F;
    const tmData: Float32Array = tmMat.data32F;

    const detailGain = 0.45 * strength;
    const localToneGain = 0.25 * strength;

    const floatRgb = new Float32Array(n * 3);
    const rgba = new Uint8ClampedArray(n * 4);

    for (let p = 0; p < n; p++) {
      const p3 = p * 3;
      const p4 = p * 4;
      const lum = Math.max(1e-4, gData[p]);
      const fineDetail = gData[p] - bfData[p];
      const midContrast = bfData[p] - bcData[p];
      const delta = fineDetail * detailGain + midContrast * localToneGain;
      const factor = Math.max(0.5, Math.min(1.6, (lum + delta) / lum));

      const r = Math.min(1, Math.max(0, tmData[p3] * factor));
      const g = Math.min(1, Math.max(0, tmData[p3 + 1] * factor));
      const b = Math.min(1, Math.max(0, tmData[p3 + 2] * factor));

      floatRgb[p3] = r;
      floatRgb[p3 + 1] = g;
      floatRgb[p3 + 2] = b;
      rgba[p4] = Math.round(r * 255);
      rgba[p4 + 1] = Math.round(g * 255);
      rgba[p4 + 2] = Math.round(b * 255);
      rgba[p4 + 3] = 255;
    }

    return { rgba, floatRgb };
  } finally {
    scope.dispose();
  }
}

/**
 * Full Exposure Bracketing / HDR Merge pipeline:
 * 1. EXIF / Luminance EV analysis & auto-sorting
 * 2. Ward MTB Exposure-invariant alignment
 * 3. Ghost Removal + Natural (Mertens) or Extended (32-bit Radiance + Tone Map) HDR
 * 4. Tiled processing for high-MP photos
 */
export async function runHdrMerge(
  frameCount: number,
  getDecodedFrame: (index: number, maxDim?: number) => Promise<DecodedFrame>,
  options: HdrMergeOptions,
  onProgress?: ProgressCallback
): Promise<StackResult> {
  const t0 = performance.now();
  if (frameCount < 2) {
    throw new Error('Для HDR / Exposure Blending необходимо минимум 2 фотографии.');
  }

  onProgress?.({ stage: 'Инициализация OpenCV WASM', percent: 3 });
  const cv = await getOpenCV();

  const maxDim = options.quality === 'preview' ? options.previewMaxDim ?? 1600 : undefined;
  const regDecodeMaxDim = maxDim ? Math.min(1024, maxDim) : 1024;

  onProgress?.({ stage: 'Анализ EXIF и расчёт EV', percent: 8 });
  const rawEvs: number[] = [];
  let fullW = 0;
  let fullH = 0;
  for (let i = 0; i < frameCount; i++) {
    const f = await getDecodedFrame(i, regDecodeMaxDim);
    const origW = f.originalWidth ?? f.width;
    const origH = f.originalHeight ?? f.height;
    const targetScale = maxDim ? Math.min(1, maxDim / Math.max(origW, origH)) : 1;
    const fw = Math.max(1, Math.round(origW * targetScale));
    const fh = Math.max(1, Math.round(origH * targetScale));
    if (fullW === 0) {
      fullW = fw;
      fullH = fh;
    } else if (fw !== fullW || fh !== fullH) {
      throw new Error(
        `Кадр #${i + 1} имеет разрешение ${fw}×${fh}, отличное от ${fullW}×${fullH}.`
      );
    }
    const ev = f.exif.computedEv ?? estimateMeanLuminanceEv(f.rgba);
    rawEvs.push(ev);
  }

  // Sort darkest -> brightest if enabled
  const indices = Array.from({ length: frameCount }, (_, i) => i);
  if (options.autoSortByEv) {
    indices.sort((a, b) => rawEvs[a] - rawEvs[b]);
  }
  const sortedEvs = indices.map((orig) => rawEvs[orig]);
  const medianEv = sortedEvs[Math.floor(sortedEvs.length / 2)];
  const relEvs = sortedEvs.map((v) => Number((v - medianEv).toFixed(2)));
  const refSortedIdx = Math.floor(indices.length / 2);

  let refExif: DecodedFrame['exif'] | undefined;
  let refRawExifDataUrl: string | undefined;

  onProgress?.({ stage: 'Выравнивание кадров (Ward MTB)', percent: 18 });
  const alignment = await alignExposureStackFromFrames(
    cv,
    frameCount,
    async (sortedPos) => {
      const f = await getDecodedFrame(indices[sortedPos], regDecodeMaxDim);
      const origW = f.originalWidth ?? f.width;
      const origH = f.originalHeight ?? f.height;
      const targetScale = maxDim ? Math.min(1, maxDim / Math.max(origW, origH)) : 1;
      const fw = Math.max(1, Math.round(origW * targetScale));
      const fh = Math.max(1, Math.round(origH * targetScale));
      if (sortedPos === refSortedIdx) {
        refExif = f.exif;
        refRawExifDataUrl = f.rawExifDataUrl;
      }
      return { rgba: f.rgba, width: f.width, height: f.height, fullWidth: fw, fullHeight: fh };
    },
    refSortedIdx,
    options.align,
    (step, total) => {
      onProgress?.({
        stage: 'Выравнивание экспозиций (MTB)',
        percent: 18 + Math.round((step / Math.max(1, total)) * 22),
        detail: `${step} / ${total}`,
      });
    }
  );

  const roi: RectROI = alignment.commonROI;
  const memPlan = assessMemoryPlan(roi.width, roi.height, frameCount, options.forceTileSize);
  if (memPlan.warning) {
    onProgress?.({ stage: 'Контроль памяти', percent: 41, detail: memPlan.warning });
  }

  let referenceRgba: Uint8ClampedArray | null = null;
  const getAlignedRoiFrame = async (sIdx: number): Promise<Uint8ClampedArray> => {
    if (sIdx === refSortedIdx && referenceRgba) {
      return referenceRgba;
    }
    const f = await getDecodedFrame(indices[sIdx], maxDim);
    const scope = new MatScope();
    try {
      const mat4 = scope.track(cv.matFromArray(f.height, f.width, cv.CV_8UC4, f.rgba));
      const { dx, dy } = alignment.shifts[sIdx];
      const shifted = scope.track(shiftMatToCommonROI(cv, mat4, dx, dy, fullW, fullH, roi));
      const buf = new Uint8ClampedArray(shifted.data);
      if (sIdx === refSortedIdx) {
        referenceRgba = buf;
      }
      return buf;
    } finally {
      scope.dispose();
    }
  };

  await getAlignedRoiFrame(refSortedIdx);

  const croppedPixels = fullW * fullH - roi.width * roi.height;
  const croppedPercent = Number(((croppedPixels / Math.max(1, fullW * fullH)) * 100).toFixed(1));

  const mergeRegion = (regionFrames: Uint8ClampedArray[], w: number, h: number) => {
    if (options.mode === 'natural') {
      return mergeMertensNatural(cv, regionFrames, relEvs, refSortedIdx, w, h, options.ghostRemoval);
    }
    return mergeExtendedHdr(cv, regionFrames, relEvs, refSortedIdx, w, h, options);
  };

  if (!memPlan.useTiling) {
    // Load only up to tileThreshold (<= 12 MP) frames for non-tiled HDR
    const alignedRois: Uint8ClampedArray[] = [];
    for (let sIdx = 0; sIdx < frameCount; sIdx++) {
      alignedRois.push(
        sIdx === refSortedIdx ? referenceRgba! : await getAlignedRoiFrame(sIdx)
      );
      onProgress?.({
        stage: 'Подготовка выровненных экспозиций',
        percent: 42 + Math.round(((sIdx + 1) / frameCount) * 16),
        detail: `Кадр ${sIdx + 1} из ${frameCount}`,
      });
    }
    onProgress?.({
      stage: options.mode === 'natural' ? 'Естественное слияние экспозиций (Mertens)' : 'Сборка 32-bit HDR и Tone Mapping',
      percent: 64,
    });
    const merged = mergeRegion(alignedRois, roi.width, roi.height);
    onProgress?.({ stage: 'Готово', percent: 100 });

    return {
      width: roi.width,
      height: roi.height,
      rgba: merged.rgba,
      floatRgb: merged.floatRgb,
      referenceRgba: referenceRgba!,
      cropInfo: {
        originalWidth: fullW,
        originalHeight: fullH,
        roi,
        croppedPercent,
      },
      tiled: false,
      elapsedMs: Math.round(performance.now() - t0),
      sortedOrder: indices,
      evValues: relEvs,
      exif: refExif,
      sourceJpegDataUrl: refRawExifDataUrl,
    };
  }

  // Batched Streaming Tiled HDR processing for 12-60+ MP stacks
  const tiles = buildTileGrid(roi.width, roi.height, memPlan.tileSize, memPlan.overlap);
  const finalized = await runStreamingTiledFusion({
    tiles,
    frameCount,
    roiWidth: roi.width,
    roiHeight: roi.height,
    overlap: memPlan.overlap,
    getAlignedRoiFrame,
    fuseTile: (tileFrames, tile) => mergeRegion(tileFrames, tile.padWidth, tile.padHeight),
    onTileDone: (done, total) => {
      onProgress?.({
        stage: 'Потоковая тайловая HDR-сборка',
        percent: 45 + Math.round((done / Math.max(1, total)) * 53),
        detail: `Тайл ${done} из ${total}`,
      });
    },
  });

  onProgress?.({ stage: 'Готово', percent: 100 });

  return {
    width: roi.width,
    height: roi.height,
    rgba: finalized.rgba,
    floatRgb: finalized.floatRgb,
    referenceRgba: referenceRgba!,
    cropInfo: {
      originalWidth: fullW,
      originalHeight: fullH,
      roi,
      croppedPercent,
    },
    tiled: true,
    elapsedMs: Math.round(performance.now() - t0),
    sortedOrder: indices,
    evValues: relEvs,
    exif: refExif,
    sourceJpegDataUrl: refRawExifDataUrl,
  };
}
