import {
  getOpenCV,
  MatScope,
  type CV,
} from './cvLoader';
import { alignExposureStackFromFrames, shiftMatToCommonROI } from './alignment';
import { estimateMeanLuminanceEv } from './decoder';
import {
  applyGuidedFilter,
  boxBlurRgb3,
  createGuidedFilterContext,
} from './guidedFilter';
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
 * Natural HDR via Two-Scale Guided Filter Exposure Fusion (Li, Kang, Hu 2013):
 * - Separates each exposure into smooth Base (illumination) and crisp Detail (texture).
 * - Uses edge-preserving Guided Filtering on luminance-based weights so flat walls/sky
 *   have zero blotches/banding while bright lamps/windows keep crisp edges with zero halos.
 * - Soft highlight shoulder prevents blown-out patches (засветы) and pyramid overshoot.
 */
function mergeNaturalGuidedFusion(
  framesRgba: Uint8ClampedArray[],
  evValues: number[],
  refIdx: number,
  width: number,
  height: number,
  ghostRemoval: boolean
): { rgba: Uint8ClampedArray; floatRgb: Float32Array } {
  const n = width * height;
  const k = framesRgba.length;

  const baseRadius = Math.max(8, Math.min(24, Math.round(Math.min(width, height) / 18)));
  const detailRadius = Math.max(3, Math.min(6, Math.round(Math.min(width, height) / 40)));
  const decompRadius = Math.max(6, Math.min(14, Math.round(Math.min(width, height) / 24)));

  const baseWeights: Float32Array[] = new Array(k);
  const detailWeights: Float32Array[] = new Array(k);
  const baseWeightSum = new Float32Array(n);
  const detailWeightSum = new Float32Array(n);

  const lumGuide = new Float32Array(n);
  const rawW = new Float32Array(n);

  for (let i = 0; i < k; i++) {
    const srcRgba = framesRgba[i];
    const ghost =
      ghostRemoval && i !== refIdx
        ? computeGhostWeight(srcRgba, framesRgba[refIdx], evValues[i] - evValues[refIdx], width, height)
        : null;

    // 1. Extract luminance guide [0..1]
    for (let p = 0, p4 = 0; p < n; p++, p4 += 4) {
      lumGuide[p] = (0.2126 * srcRgba[p4] + 0.7152 * srcRgba[p4 + 1] + 0.0722 * srcRgba[p4 + 2]) / 255.0;
    }

    // 2. Compute initial visibility weight: saliency (Laplacian contrast) * luminance well-exposedness * clipGuard
    for (let y = 0; y < height; y++) {
      const yUp = y > 0 ? y - 1 : 0;
      const yDn = y + 1 < height ? y + 1 : height - 1;
      const row = y * width;
      const upRow = yUp * width;
      const dnRow = yDn * width;
      for (let x = 0; x < width; x++) {
        const xL = x > 0 ? x - 1 : 0;
        const xR = x + 1 < width ? x + 1 : width - 1;
        const p = row + x;
        const p4 = p * 4;

        const lap = Math.abs(
          lumGuide[row + xL] + lumGuide[row + xR] + lumGuide[upRow + x] + lumGuide[dnRow + x] - 4.0 * lumGuide[p]
        );
        const contrast = Math.pow(lap + 0.04, 0.35);

        const lumIdx = Math.min(255, Math.max(0, Math.round(lumGuide[p] * 255.0)));
        const exposed = WELL_EXPOSED_LUT[lumIdx];

        const maxC = Math.max(srcRgba[p4], srcRgba[p4 + 1], srcRgba[p4 + 2]) / 255.0;
        const minC = Math.min(srcRgba[p4], srcRgba[p4 + 1], srcRgba[p4 + 2]) / 255.0;
        let clipGuard = 1.0;
        if (i > 0) clipGuard *= smoothstep(0.95, 0.76, maxC);
        if (i < k - 1) clipGuard *= smoothstep(0.02, 0.10, minC);

        const gFactor = ghost ? ghost[p] : 1.0;
        rawW[p] = contrast * (exposed * clipGuard + 1e-4) * gFactor + 1e-6;
      }
    }

    // 3. Edge-aware Guided Filter refinement at Base (large) and Detail (fine) scales
    const gfBase = createGuidedFilterContext(lumGuide, width, height, baseRadius, 0.25);
    const wB = new Float32Array(n);
    applyGuidedFilter(gfBase, rawW, wB);

    const gfDetail = createGuidedFilterContext(lumGuide, width, height, detailRadius, 1e-4);
    const wD = new Float32Array(n);
    applyGuidedFilter(gfDetail, rawW, wD);

    for (let p = 0; p < n; p++) {
      const vb = Math.max(1e-6, wB[p]);
      const vd = Math.max(1e-6, wD[p]);
      wB[p] = vb;
      wD[p] = vd;
      baseWeightSum[p] += vb;
      detailWeightSum[p] += vd;
    }

    baseWeights[i] = wB;
    detailWeights[i] = wD;
  }

  for (let i = 0; i < k; i++) {
    const wB = baseWeights[i];
    const wD = detailWeights[i];
    for (let p = 0; p < n; p++) {
      wB[p] /= baseWeightSum[p];
      wD[p] /= detailWeightSum[p];
    }
  }

  // 4. Two-Scale Base + Detail Fusion
  const outRgb = new Float32Array(n * 3);
  const imgRgb = new Float32Array(n * 3);
  const baseRgb = new Float32Array(n * 3);

  for (let i = 0; i < k; i++) {
    const srcRgba = framesRgba[i];
    for (let p = 0, p3 = 0, p4 = 0; p < n; p++, p3 += 3, p4 += 4) {
      imgRgb[p3] = srcRgba[p4] / 255.0;
      imgRgb[p3 + 1] = srcRgba[p4 + 1] / 255.0;
      imgRgb[p3 + 2] = srcRgba[p4 + 2] / 255.0;
    }

    boxBlurRgb3(imgRgb, width, height, decompRadius, baseRgb);

    const wB = baseWeights[i];
    const wD = detailWeights[i];
    for (let p = 0, p3 = 0; p < n; p++, p3 += 3) {
      const wb = wB[p];
      const wd = wD[p];
      const br = baseRgb[p3];
      const bg = baseRgb[p3 + 1];
      const bb = baseRgb[p3 + 2];
      outRgb[p3] += wb * br + wd * (imgRgb[p3] - br);
      outRgb[p3 + 1] += wb * bg + wd * (imgRgb[p3 + 1] - bg);
      outRgb[p3 + 2] += wb * bb + wd * (imgRgb[p3 + 2] - bb);
    }
  }

  // 5. Soft highlight shoulder + clamp to [0, 1]
  const rgba = new Uint8ClampedArray(n * 4);
  for (let p = 0, p3 = 0, p4 = 0; p < n; p++, p3 += 3, p4 += 4) {
    let r = outRgb[p3];
    let g = outRgb[p3 + 1];
    let b = outRgb[p3 + 2];
    if (r > 0.90) r = 0.90 + (r - 0.90) / (1.0 + (r - 0.90) * 3.0);
    if (g > 0.90) g = 0.90 + (g - 0.90) / (1.0 + (g - 0.90) * 3.0);
    if (b > 0.90) b = 0.90 + (b - 0.90) / (1.0 + (b - 0.90) * 3.0);
    r = r < 0 ? 0 : r > 1 ? 1 : r;
    g = g < 0 ? 0 : g > 1 ? 1 : g;
    b = b < 0 ? 0 : b > 1 ? 1 : b;

    outRgb[p3] = r;
    outRgb[p3 + 1] = g;
    outRgb[p3 + 2] = b;
    rgba[p4] = Math.round(r * 255);
    rgba[p4 + 1] = Math.round(g * 255);
    rgba[p4 + 2] = Math.round(b * 255);
    rgba[p4 + 3] = 255;
  }

  return { rgba, floatRgb: outRgb };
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
  const rawSmallFrames: Array<{
    rgba: Uint8ClampedArray;
    width: number;
    height: number;
    exif: DecodedFrame['exif'];
    rawExifDataUrl?: string;
  }> = [];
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
    rawSmallFrames.push({
      rgba: f.rgba,
      width: f.width,
      height: f.height,
      exif: f.exif,
      rawExifDataUrl: f.rawExifDataUrl,
    });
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

  const sortedSmall = indices.map((orig) => rawSmallFrames[orig]);
  rawSmallFrames.length = 0;
  const refExif = sortedSmall[refSortedIdx]?.exif;
  const refRawExifDataUrl = sortedSmall[refSortedIdx]?.rawExifDataUrl;
  const smallRegFrames = sortedSmall.map((s) => s.rgba);

  onProgress?.({ stage: 'Выравнивание кадров (Ward MTB)', percent: 18 });
  const alignment = await alignExposureStackFromFrames(
    cv,
    frameCount,
    async (sortedPos) => {
      const s = sortedSmall[sortedPos];
      return { rgba: s.rgba, width: s.width, height: s.height, fullWidth: fullW, fullHeight: fullH };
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
  sortedSmall.length = 0;

  // Compute global EV calibration & scene luminance stats on downscaled frames before freeing them
  const globalStats = computeGlobalHdrStats(smallRegFrames, sortedEvs, refSortedIdx);
  smallRegFrames.length = 0;

  const roi: RectROI = alignment.commonROI;
  const memPlan = assessMemoryPlan(roi.width, roi.height, frameCount, options.forceTileSize);
  if (memPlan.warning) {
    onProgress?.({ stage: 'Контроль памяти', percent: 41, detail: memPlan.warning });
  }

  let referenceRgba: Uint8ClampedArray | null = null;
  const canCacheAllRoi = roi.width * roi.height * 4 * frameCount <= 96_000_000;
  const alignedCache: Array<Uint8ClampedArray | undefined> | null = canCacheAllRoi
    ? new Array(frameCount)
    : null;

  const getAlignedRoiFrame = async (sIdx: number): Promise<Uint8ClampedArray> => {
    if (sIdx === refSortedIdx && referenceRgba) {
      return referenceRgba;
    }
    if (alignedCache?.[sIdx]) {
      return alignedCache[sIdx]!;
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
      if (alignedCache) {
        alignedCache[sIdx] = buf;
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
      return mergeNaturalGuidedFusion(regionFrames, relEvs, refSortedIdx, w, h, options.ghostRemoval);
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
          ? 'Естественное слияние экспозиций (Guided Fusion)'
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
