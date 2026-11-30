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
  const twoSigmaSq = 2 * 0.18 * 0.18;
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

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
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

interface GlobalHdrStats {
  calibratedEvs: number[];
  globalKey: number;
  globalWhite: number;
}

/**
 * Calibrates empirical relative exposure ratios against the reference frame
 * on well-exposed midtones (eliminates step bands from JPEG S-curves / rounded EXIF)
 * and computes global scene luminance key + 99.5% white point across the whole frame.
 */
function computeGlobalHdrStats(
  smallFrames: Uint8ClampedArray[],
  rawEvs: number[],
  refIdx: number
): GlobalHdrStats {
  const k = smallFrames.length;
  const n = smallFrames[refIdx].length / 4;
  const ref = smallFrames[refIdx];
  const refRawEv = rawEvs[refIdx];
  const calibratedEvs = new Array<number>(k);
  calibratedEvs[refIdx] = 0;

  for (let i = 0; i < k; i++) {
    if (i === refIdx) continue;
    const cur = smallFrames[i];
    const ratios: number[] = [];
    const step = Math.max(1, Math.floor(n / 12000));

    for (let p = 0; p < n; p += step) {
      const o = p * 4;
      const rR = ref[o], rG = ref[o + 1], rB = ref[o + 2];
      const cR = cur[o], cG = cur[o + 1], cB = cur[o + 2];

      const rMax = Math.max(rR, rG, rB);
      const rMin = Math.min(rR, rG, rB);
      const cMax = Math.max(cR, cG, cB);
      const cMin = Math.min(cR, cG, cB);

      if (rMin > 30 && rMax < 225 && cMin > 25 && cMax < 230) {
        const rL = 0.2126 * SRGB_TO_LINEAR[rR] + 0.7152 * SRGB_TO_LINEAR[rG] + 0.0722 * SRGB_TO_LINEAR[rB];
        const cL = 0.2126 * SRGB_TO_LINEAR[cR] + 0.7152 * SRGB_TO_LINEAR[cG] + 0.0722 * SRGB_TO_LINEAR[cB];
        if (rL > 1e-3 && cL > 1e-3) {
          ratios.push(Math.log2(cL / rL));
        }
      }
    }

    const exifDelta = rawEvs[i] - refRawEv;
    if (ratios.length >= 40) {
      ratios.sort((a, b) => a - b);
      const medianEv = ratios[Math.floor(ratios.length / 2)];
      // Keep empirical calibration bounded near EXIF delta when available
      calibratedEvs[i] = Math.max(exifDelta - 1.2, Math.min(exifDelta + 1.2, medianEv));
    } else {
      calibratedEvs[i] = exifDelta;
    }
  }

  // Estimate global scene luminance distribution on downscaled frames (including small bright lamps)
  const sampleStep = Math.max(1, Math.floor(n / 32000));
  const lums: number[] = [];
  let logSum = 0;
  let maxLum = 0.5;

  for (let p = 0; p < n; p += sampleStep) {
    const p4 = p * 4;
    let lumAcc = 0;
    let wAcc = 0;
    for (let i = 0; i < k; i++) {
      const rgba = smallFrames[i];
      const r8 = rgba[p4], g8 = rgba[p4 + 1], b8 = rgba[p4 + 2];
      const maxC = Math.max(r8, g8, b8) / 255;
      const minC = Math.min(r8, g8, b8) / 255;
      const mid = Math.round(((r8 + g8 + b8) / (3 * 255)) * 255);
      let w = WELL_EXPOSED_LUT[mid];
      if (i > 0) w *= smoothstep(0.96, 0.78, maxC);
      if (i < k - 1) w *= smoothstep(0.02, 0.12, minC);
      w = Math.max(1e-5, w);

      const invExp = Math.pow(2, -calibratedEvs[i]);
      const lum =
        (0.2126 * SRGB_TO_LINEAR[r8] + 0.7152 * SRGB_TO_LINEAR[g8] + 0.0722 * SRGB_TO_LINEAR[b8]) *
        invExp;
      lumAcc += lum * w;
      wAcc += w;
    }
    const L = lumAcc / Math.max(1e-5, wAcc);
    lums.push(L);
    logSum += Math.log(1e-4 + L);
    if (L > maxLum) maxLum = L;
  }

  lums.sort((a, b) => a - b);
  const logAvg = Math.exp(logSum / Math.max(1, lums.length));
  const globalKey = 0.24 / Math.max(1e-3, logAvg);
  const p995 = lums[Math.min(lums.length - 1, Math.floor(lums.length * 0.995))] ?? 1.0;
  // Include true scene peak so small bright lamps in dark rooms never clip to white
  const globalWhite = Math.max(4.0, p995 * globalKey * 1.15, maxLum * globalKey * 1.05);

  return { calibratedEvs, globalKey, globalWhite };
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
  const scale = Math.pow(2, -relEvDiff);

  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const rR = refRgba[o], rG = refRgba[o + 1], rB = refRgba[o + 2];
    const fR = frameRgba[o], fG = frameRgba[o + 1], fB = frameRgba[o + 2];

    const rL = (0.2126 * rR + 0.7152 * rG + 0.0722 * rB) / 255;
    const fL = (0.2126 * fR + 0.7152 * fG + 0.0722 * fB) / 255;

    if (rL > 0.90 || rL < 0.07 || fL > 0.94 || fL < 0.04) {
      out[i] = 1.0;
      continue;
    }

    const rLin = 0.2126 * SRGB_TO_LINEAR[rR] + 0.7152 * SRGB_TO_LINEAR[rG] + 0.0722 * SRGB_TO_LINEAR[rB];
    const fLinNorm =
      (0.2126 * SRGB_TO_LINEAR[fR] + 0.7152 * SRGB_TO_LINEAR[fG] + 0.0722 * SRGB_TO_LINEAR[fB]) * scale;
    const diff = Math.abs(rLin - fLinNorm) / Math.max(0.05, rLin + fLinNorm);

    if (diff < 0.32) {
      out[i] = 1.0;
    } else {
      const t = Math.min(1.0, (diff - 0.32) / 0.45);
      out[i] = Math.max(0.05, 1.0 - t * t);
    }
  }
  return out;
}

/**
 * Natural HDR via Mertens Exposure Fusion (2007) tuned for clean interior photography:
 * Gaussian-smoothed weight maps prevent wall/ceiling banding, balanced weights preserve natural color.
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

      const rawW = new Float32Array(n);
      const srcRgba = framesRgba[i];

      for (let p = 0, p3 = 0, p4 = 0; p < n; p++, p3 += 3, p4 += 4) {
        const r = rgbData[p3];
        const g = rgbData[p3 + 1];
        const b = rgbData[p3 + 2];

        const contrast = Math.sqrt(Math.abs(lapData[p]) + 1e-4);
        const mean = (r + g + b) / 3.0;
        const sat = Math.pow(
          Math.sqrt(((r - mean) ** 2 + (g - mean) ** 2 + (b - mean) ** 2) / 3.0) + 0.05,
          0.25
        );
        const exposed =
          WELL_EXPOSED_LUT[srcRgba[p4]] *
          WELL_EXPOSED_LUT[srcRgba[p4 + 1]] *
          WELL_EXPOSED_LUT[srcRgba[p4 + 2]];
        const maxC = Math.max(r, g, b);
        const minC = Math.min(r, g, b);
        let clipGuard = 1.0;
        if (i > 0) clipGuard *= smoothstep(0.96, 0.80, maxC);
        if (i < k - 1) clipGuard *= smoothstep(0.02, 0.10, minC);

        const gFactor = ghost ? ghost[p] : 1.0;
        rawW[p] = contrast * sat * (exposed * clipGuard + 1e-5) * gFactor + 1e-8;
      }

      // Smooth weight map spatially to eliminate banding on painted interior walls/ceilings
      const wMat = scope.track(cv.matFromArray(height, width, cv.CV_32F, rawW));
      const wSmooth = scope.track(new cv.Mat());
      cv.GaussianBlur(wMat, wSmooth, new cv.Size(5, 5), 1.2);
      const sData = new Float32Array(wSmooth.data32F);
      for (let p = 0; p < n; p++) {
        const v = Math.max(1e-8, sData[p]);
        sData[p] = v;
        weightSum[p] += v;
      }
      weightMaps.push(sData);
    } finally {
      scope.dispose();
    }
  }

  for (let i = 0; i < k; i++) {
    const w = weightMaps[i];
    for (let p = 0; p < n; p++) {
      w[p] /= weightSum[p];
    }
  }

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
 * Lightroom-grade Extended HDR for Interior & Architectural Photography:
 * 1. Empirical EV calibration + C1-smooth raised-cosine highlight/shadow weights (zero light bands)
 * 2. True 32-bit Linear Radiance Map
 * 3. Global scene-consistent Durand-Dorsey Bilateral Local Tone Mapping (zero window halos!)
 * 4. Chrominance-preserving Filmic rolloff + natural highlight desaturation (accurate interior colors)
 */
function mergeExtendedHdr(
  cv: CV,
  framesRgba: Uint8ClampedArray[],
  stats: GlobalHdrStats,
  refIdx: number,
  width: number,
  height: number,
  options: HdrMergeOptions
): { rgba: Uint8ClampedArray; floatRgb: Float32Array } {
  const n = width * height;
  const k = framesRgba.length;
  const evs = stats.calibratedEvs;
  const refEv = evs[refIdx];

  const radiance = new Float32Array(n * 3);
  const weightSum = new Float32Array(n);

  for (let i = 0; i < k; i++) {
    const rgba = framesRgba[i];
    const relEv = evs[i] - refEv;
    const invExposure = Math.pow(2, -relEv);
    const isDarkest = i === 0;
    const isBrightest = i === k - 1;
    const ghost =
      options.ghostRemoval && i !== refIdx
        ? computeGhostWeight(rgba, framesRgba[refIdx], relEv, width, height)
        : null;

    for (let p = 0, p4 = 0, p3 = 0; p < n; p++, p4 += 4, p3 += 3) {
      const r8 = rgba[p4];
      const g8 = rgba[p4 + 1];
      const b8 = rgba[p4 + 2];

      const maxC = Math.max(r8, g8, b8) / 255.0;
      const minC = Math.min(r8, g8, b8) / 255.0;
      const midIdx = Math.min(255, Math.max(0, Math.round((r8 + g8 + b8) / 3)));

      // Best-visibility weight: strongly prefers frames where the object is well-exposed (~0.5)
      // and excludes clipped bright frames so lamps keep full detail from darker frames
      let w = WELL_EXPOSED_LUT[midIdx];
      if (!isDarkest) {
        w *= smoothstep(0.96, 0.78, maxC);
      }
      if (!isBrightest) {
        w *= smoothstep(0.02, 0.12, minC);
      }
      w = Math.max(1e-5, w);
      if (ghost) w *= ghost[p];

      radiance[p3] += SRGB_TO_LINEAR[r8] * invExposure * w;
      radiance[p3 + 1] += SRGB_TO_LINEAR[g8] * invExposure * w;
      radiance[p3 + 2] += SRGB_TO_LINEAR[b8] * invExposure * w;
      weightSum[p] += w;
    }
  }

  // Normalize radiance and extract log10(luminance) for edge-preserving bilateral compression
  const logLumArr = new Float32Array(n);
  const lumArr = new Float32Array(n);
  const key = stats.globalKey;

  for (let p = 0, p3 = 0; p < n; p++, p3 += 3) {
    const invW = weightSum[p] > 0 ? 1.0 / weightSum[p] : 1.0;
    const r = radiance[p3] * invW;
    const g = radiance[p3 + 1] * invW;
    const b = radiance[p3 + 2] * invW;
    radiance[p3] = r;
    radiance[p3 + 1] = g;
    radiance[p3 + 2] = b;

    const L = Math.max(1e-5, (0.2126 * r + 0.7152 * g + 0.0722 * b) * key);
    lumArr[p] = L;
    logLumArr[p] = Math.log10(L + 1e-4);
  }

  // Edge-preserving Bilateral Base/Detail separation on downscaled log-luminance
  const baseLogArr = new Float32Array(n);
  const scope = new MatScope();
  try {
    const logMat = scope.track(cv.matFromArray(height, width, cv.CV_32F, logLumArr));
    const smallW = Math.max(16, Math.round(width / 2));
    const smallH = Math.max(16, Math.round(height / 2));
    const smallLog = scope.track(new cv.Mat());
    cv.resize(logMat, smallLog, new cv.Size(smallW, smallH), 0, 0, cv.INTER_AREA);

    const smallBase = scope.track(new cv.Mat());
    // Edge-preserving bilateral filter: smooths illumination without bleeding bright windows into walls
    cv.bilateralFilter(smallLog, smallBase, 9, 0.35, 10.0);

    const upBase = scope.track(new cv.Mat());
    cv.resize(smallBase, upBase, new cv.Size(width, height), 0, 0, cv.INTER_LINEAR);
    baseLogArr.set(upBase.data32F);
  } finally {
    scope.dispose();
  }

  const strength = Math.min(1, Math.max(0, options.toneStrength));
  const satControl = Math.min(1.5, Math.max(0.75, options.saturation));
  // Asymmetric Lightroom-style base compression: pulls highlights (lamps/windows) down further than midtones
  const shadowSlope = 1.0 - 0.42 * strength;
  const highlightSlope = 1.0 - 0.62 * strength;
  const detailBoost = 1.0 + 0.18 * strength;
  const whiteSq = stats.globalWhite * stats.globalWhite;

  const floatRgb = new Float32Array(n * 3);
  const rgba = new Uint8ClampedArray(n * 4);

  for (let p = 0, p3 = 0, p4 = 0; p < n; p++, p3 += 3, p4 += 4) {
    const L = lumArr[p];
    const logL = logLumArr[p];
    const base = baseLogArr[p];
    const detail = logL - base;

    // Compress smooth illumination base while keeping architectural & lamp detail crisp & halo-free
    const compressedBase = base > 0 ? base * highlightSlope : base * shadowSlope;
    const outLogL = compressedBase + detail * detailBoost;
    const compressedL = Math.max(0, Math.pow(10, outLogL) - 1e-4);

    // Smooth Filmic/Reinhard shoulder rolloff using global scene white point
    const mappedL = (compressedL * (1.0 + compressedL / whiteSq)) / (1.0 + compressedL);

    // Preserve exact original hue ratios (R/L, G/L, B/L)
    const rRatio = (radiance[p3] * key) / L;
    const gRatio = (radiance[p3 + 1] * key) / L;
    const bRatio = (radiance[p3 + 2] * key) / L;

    let tr = mappedL * rRatio;
    let tg = mappedL * gRatio;
    let tb = mappedL * bRatio;

    // Gentle highlight desaturation above 0.72 so sunlit windows roll off cleanly to natural white
    const lOut = 0.2126 * tr + 0.7152 * tg + 0.0722 * tb;
    const highDesat = lOut > 0.72 ? 1.0 - 0.55 * smoothstep(0.72, 1.0, Math.min(1.0, lOut)) : 1.0;
    const effSat = satControl * highDesat;

    tr = lOut + (tr - lOut) * effSat;
    tg = lOut + (tg - lOut) * effSat;
    tb = lOut + (tb - lOut) * effSat;

    const sr = linearToSrgbChannel(tr);
    const sg = linearToSrgbChannel(tg);
    const sb = linearToSrgbChannel(tb);

    floatRgb[p3] = sr;
    floatRgb[p3 + 1] = sg;
    floatRgb[p3 + 2] = sb;
    rgba[p4] = Math.round(sr * 255);
    rgba[p4 + 1] = Math.round(sg * 255);
    rgba[p4 + 2] = Math.round(sb * 255);
    rgba[p4 + 3] = 255;
  }

  return { rgba, floatRgb };
}

/**
 * Full Exposure Bracketing / HDR Merge pipeline:
 * 1. EXIF / Luminance EV analysis & auto-sorting
 * 2. Ward MTB Exposure-invariant alignment
 * 3. Empirical EV calibration + Global scene luminance analysis (zero tile seams)
 * 4. Ghost Removal + Natural (Mertens) or Lightroom-grade Extended HDR (32-bit Radiance + Bilateral Tone Mapping)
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
  const rawSmallFrames: Uint8ClampedArray[] = [];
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
    rawSmallFrames.push(f.rgba);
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
  const smallRegFrames = indices.map((orig) => rawSmallFrames[orig]);
  rawSmallFrames.length = 0;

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

  // Compute global EV calibration & scene luminance stats on downscaled frames before freeing them
  const globalStats = computeGlobalHdrStats(smallRegFrames, sortedEvs, refSortedIdx);
  smallRegFrames.length = 0;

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
    return mergeExtendedHdr(cv, regionFrames, globalStats, refSortedIdx, w, h, options);
  };

  if (!memPlan.useTiling) {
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
      stage:
        options.mode === 'natural'
          ? 'Естественное слияние экспозиций (Mertens)'
          : 'Сборка 32-bit HDR и Bilateral Tone Mapping',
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
