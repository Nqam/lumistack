import {
  getOpenCV,
  MatScope,
  mat32FC3ToFloatRgb,
  mat32FC3ToRgba,
  rgbaToMat32FC3,
  type CV,
} from './cvLoader';
import { alignFocusStackFromFrames, warpMatToCommonROI } from './alignment';
import {
  assessMemoryPlan,
  buildTileGrid,
  runStreamingTiledFusion,
} from './memory';
import type {
  DecodedFrame,
  FocusStackOptions,
  ProgressCallback,
  RectROI,
  StackResult,
} from './types';

function choosePyramidLevels(width: number, height: number): number {
  const minSide = Math.min(width, height);
  let levels = 1;
  let s = minSide;
  while (s >= 32 && levels < 7) {
    s = Math.floor(s / 2);
    levels++;
  }
  return Math.max(3, levels);
}

/**
 * Builds a Gaussian pyramid [0..levels-1] and Laplacian pyramid [0..levels-1] from a CV_32FC3 Mat.
 * Caller owns returned Mats (tracked in scope).
 */
function buildLaplacianPyramid(cv: CV, src32f3: CV, levels: number, scope: MatScope): {
  gauss: CV[];
  lap: CV[];
} {
  const gauss: CV[] = [src32f3];
  for (let l = 1; l < levels; l++) {
    const down = scope.track(new cv.Mat());
    cv.pyrDown(gauss[l - 1], down);
    gauss.push(down);
  }

  const lap: CV[] = [];
  for (let l = 0; l < levels - 1; l++) {
    const up = scope.track(new cv.Mat());
    cv.pyrUp(gauss[l + 1], up, gauss[l].size());
    const diff = scope.track(new cv.Mat());
    cv.subtract(gauss[l], up, diff);
    lap.push(diff);
  }
  lap.push(gauss[levels - 1]); // Coarsest base residual
  return { gauss, lap };
}

/**
 * Reconstructs a CV_32FC3 image from a Laplacian pyramid [0..levels-1].
 */
function reconstructFromLaplacianPyramid(cv: CV, lap: CV[], scope: MatScope): CV {
  let current = lap[lap.length - 1].clone();
  scope.track(current);
  for (let l = lap.length - 2; l >= 0; l--) {
    const up = scope.track(new cv.Mat());
    cv.pyrUp(current, up, lap[l].size());
    const next = scope.track(new cv.Mat());
    cv.add(up, lap[l], next);
    current = next;
  }
  return current;
}

function fastPow(x: number, power: number): number {
  if (power === 1.5) return x * Math.sqrt(x);
  if (power === 2.0) return x * x;
  if (power === 2.5) return x * x * Math.sqrt(x);
  if (power === 3.0) return x * x * x;
  if (power === 3.5) {
    const x2 = x * x;
    return x2 * x * Math.sqrt(x);
  }
  if (power === 4.0) {
    const x2 = x * x;
    return x2 * x2;
  }
  if (power === 4.5) {
    const x2 = x * x;
    return x2 * x2 * Math.sqrt(x);
  }
  if (power === 5.0) {
    const x2 = x * x;
    return x2 * x2 * x;
  }
  if (power === 5.5) {
    const x2 = x * x;
    return x2 * x2 * x * Math.sqrt(x);
  }
  if (power === 6.0) {
    const x3 = x * x * x;
    return x3 * x3;
  }
  if (power === 7.0) {
    const x3 = x * x * x;
    return x3 * x3 * x;
  }
  return Math.pow(x, power);
}

/**
 * Computes macro-tuned 1-channel focus energy CV_32FC1 for a pyramid level:
 * Sum-Modified-Laplacian (SML: |d²I/dx²| + |d²I/dy²|, never cancels on thin insect hairs/bristles)
 * + normalized luminance central-difference gradient in a single pass (zero Sobel Mat overhead).
 */
function computeLevelEnergy(cv: CV, _lapLevel: CV, gaussLevel: CV, isBase: boolean, scope: MatScope): CV {
  const gray = scope.track(new cv.Mat());
  cv.cvtColor(gaussLevel, gray, cv.COLOR_RGB2GRAY);

  const rows = gaussLevel.rows;
  const cols = gaussLevel.cols;
  const n = rows * cols;
  const gData: Float32Array = gray.data32F;
  const rawEnergy = new Float32Array(n);

  for (let y = 0; y < rows; y++) {
    const yUp = y > 0 ? y - 1 : 0;
    const yDn = y + 1 < rows ? y + 1 : rows - 1;
    const rowOff = y * cols;
    const upOff = yUp * cols;
    const dnOff = yDn * cols;
    for (let x = 0; x < cols; x++) {
      const xL = x > 0 ? x - 1 : 0;
      const xR = x + 1 < cols ? x + 1 : cols - 1;
      const p = rowOff + x;
      const gL = gData[rowOff + xL];
      const gR = gData[rowOff + xR];
      const gU = gData[upOff + x];
      const gD = gData[dnOff + x];
      const grad = Math.hypot(gR - gL, gD - gU);
      const norm = 1.0 / (gData[p] + 0.12);
      if (isBase) {
        rawEnergy[p] = grad * norm;
      } else {
        const c2 = 2.0 * gData[p];
        const sml = Math.abs(gL - c2 + gR) + Math.abs(gU - c2 + gD);
        rawEnergy[p] = (sml + 0.45 * grad) * norm;
      }
    }
  }

  const combined = scope.track(cv.matFromArray(rows, cols, cv.CV_32F, rawEnergy));
  const smooth = scope.track(new cv.Mat());
  cv.GaussianBlur(combined, smooth, new cv.Size(5, 5), 1.15);
  return smooth;
}

/**
 * Fast 1-pass DMap focus score directly from RGBA Uint8ClampedArray (avoids 3-channel float conversion).
 */
function computeDmapFocusScoreFromRgba(
  cv: CV,
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): Float32Array {
  const n = width * height;
  const lum = new Float32Array(n);
  for (let p = 0, p4 = 0; p < n; p++, p4 += 4) {
    lum[p] = (0.2126 * rgba[p4] + 0.7152 * rgba[p4 + 1] + 0.0722 * rgba[p4 + 2]) / 255.0;
  }
  const raw = new Float32Array(n);
  for (let y = 0; y < height; y++) {
    const yUp = y > 0 ? y - 1 : 0;
    const yDn = y + 1 < height ? y + 1 : height - 1;
    const rowOff = y * width;
    const upOff = yUp * width;
    const dnOff = yDn * width;
    for (let x = 0; x < width; x++) {
      const xL = x > 0 ? x - 1 : 0;
      const xR = x + 1 < width ? x + 1 : width - 1;
      const p = rowOff + x;
      const lL = lum[rowOff + xL];
      const lR = lum[rowOff + xR];
      const lU = lum[upOff + x];
      const lD = lum[dnOff + x];
      const c2 = 2.0 * lum[p];
      const sml = Math.abs(lL - c2 + lR) + Math.abs(lU - c2 + lD);
      const grad = Math.hypot(lR - lL, lD - lU);
      raw[p] = (sml + 0.45 * grad) / (lum[p] + 0.12);
    }
  }
  const scope = new MatScope();
  try {
    const mat = scope.track(cv.matFromArray(height, width, cv.CV_32F, raw));
    const smooth = scope.track(new cv.Mat());
    cv.GaussianBlur(mat, smooth, new cv.Size(5, 5), 1.15);
    return new Float32Array(smooth.data32F);
  } finally {
    scope.dispose();
  }
}

/**
 * Spatial neighborhood consistency filter (inspired by PetteriAimonen/focus-stack):
 * removes isolated wrong-frame speckles caused by bokeh noise or specular glints on insect chitin.
 */
function applyConsistencyFilter(
  winners: Uint16Array,
  frameCount: number,
  width: number,
  height: number,
  radius = 2
): Uint16Array {
  if (width < 8 || height < 8 || frameCount <= 1) return winners;
  const out = new Uint16Array(winners);
  const counts = new Uint16Array(frameCount);
  const winArea = (2 * radius + 1) * (2 * radius + 1);
  const minConsensus = Math.floor(winArea * 0.28);

  for (let y = radius; y < height - radius; y++) {
    for (let x = radius; x < width - radius; x++) {
      counts.fill(0);
      let bestIdx = winners[y * width + x];
      let bestCnt = 0;
      for (let dy = -radius; dy <= radius; dy++) {
        const row = (y + dy) * width;
        for (let dx = -radius; dx <= radius; dx++) {
          const idx = winners[row + x + dx];
          const c = ++counts[idx];
          if (c > bestCnt) {
            bestCnt = c;
            bestIdx = idx;
          }
        }
      }
      const centerIdx = winners[y * width + x];
      if (counts[centerIdx] < minConsensus && bestIdx !== centerIdx) {
        out[y * width + x] = bestIdx;
      }
    }
  }
  return out;
}

/**
 * Generates an HSV-like rainbow color palette for Focus Map visualization.
 */
function frameIndexColor(index: number, total: number): [number, number, number] {
  const t = total <= 1 ? 0.5 : index / (total - 1);
  const h = t * 4.5; // blue -> cyan -> green -> yellow -> red
  const i = Math.floor(h);
  const f = h - i;
  const q = 1 - f;
  let r = 0, g = 0, b = 0;
  switch (i % 6) {
    case 0: r = 0.2; g = 0.3 + 0.7 * f; b = 1.0; break;
    case 1: r = 0.2; g = 1.0; b = q; break;
    case 2: r = f; g = 1.0; b = 0.2; break;
    case 3: r = 1.0; g = q; b = 0.2; break;
    default: r = 1.0; g = 0.2; b = f; break;
  }
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
}

/**
 * Streams a single ROI / tile across all frames using power-weighted Laplacian Pyramid fusion
 * (or DMap guided fusion), keeping only 1 frame's pyramids + accumulators in WASM heap at a time.
 */
async function fuseStackStreaming(
  cv: CV,
  frameCount: number,
  getFrameRgba: (index: number) => Promise<Uint8ClampedArray>,
  width: number,
  height: number,
  options: FocusStackOptions,
  buildFocusMap: boolean,
  onFrameDone?: (passIdx: number, totalPasses: number) => void
): Promise<{ rgba: Uint8ClampedArray; floatRgb: Float32Array; focusMapRgba?: Uint8ClampedArray }> {
  const levels = choosePyramidLevels(width, height);

  // Persistent accumulators across frames (cleaned up manually in finally)
  const accumLap: CV[] = [];
  const accumWeight: CV[] = [];
  const bestFineEnergy = new Float32Array(width * height);
  const bestFrameIndex = buildFocusMap ? new Uint16Array(width * height) : null;

  try {
    // Initialize pyramid accumulators
    let w = width;
    let h = height;
    for (let l = 0; l < levels; l++) {
      accumLap.push(cv.Mat.zeros(h, w, cv.CV_32FC3));
      accumWeight.push(cv.Mat.zeros(h, w, cv.CV_32F));
      w = Math.ceil(w / 2);
      h = Math.ceil(h / 2);
    }

    // In 'dmap' mode, compute a shared spatial focus index map first, then blend via smoothed weights
    let dmapWinners: Uint16Array | null = null;
    let dmapWinnerCounts: Uint32Array | null = null;
    const totalPasses = options.algorithm === 'dmap' ? frameCount * 2 : frameCount;
    let donePasses = 0;

    if (options.algorithm === 'dmap') {
      dmapWinners = new Uint16Array(width * height);
      const maxScore = new Float32Array(width * height);
      for (let i = 0; i < frameCount; i++) {
        const frameRgba = await getFrameRgba(i);
        const data = computeDmapFocusScoreFromRgba(cv, frameRgba, width, height);
        for (let p = 0; p < data.length; p++) {
          if (data[p] > maxScore[p]) {
            maxScore[p] = data[p];
            dmapWinners[p] = i;
          }
        }
        donePasses++;
        onFrameDone?.(donePasses, totalPasses);
      }
      dmapWinners = applyConsistencyFilter(dmapWinners, frameCount, width, height, 2);
      dmapWinnerCounts = new Uint32Array(frameCount);
      for (let p = 0; p < dmapWinners.length; p++) {
        dmapWinnerCounts[dmapWinners[p]]++;
      }
    }

    for (let i = 0; i < frameCount; i++) {
      if (options.algorithm === 'dmap' && dmapWinnerCounts && dmapWinnerCounts[i] === 0) {
        donePasses++;
        onFrameDone?.(donePasses, totalPasses);
        continue;
      }
      const frameRgba = await getFrameRgba(i);
      const scope = new MatScope();
      try {
        const mat32f3 = scope.track(rgbaToMat32FC3(cv, frameRgba, width, height));
        const { gauss, lap } = buildLaplacianPyramid(cv, mat32f3, levels, scope);

        if (options.algorithm === 'dmap' && dmapWinners) {
          // Fast WASM Gaussian smoothing of consistency-filtered winner mask + zero-weight skip
          const maskData = new Float32Array(width * height);
          for (let p = 0; p < maskData.length; p++) {
            maskData[p] = dmapWinners[p] === i ? 1.0 : 0.0;
          }
          const maskMat = scope.track(cv.matFromArray(height, width, cv.CV_32F, maskData));
          const smoothMask = scope.track(new cv.Mat());
          const k = (options.smoothRadius ?? 3) * 2 + 3;
          cv.GaussianBlur(maskMat, smoothMask, new cv.Size(k, k), 2.2);

          let wMask = smoothMask;
          for (let l = 0; l < levels; l++) {
            if (l > 0) {
              const down = scope.track(new cv.Mat());
              cv.pyrDown(wMask, down);
              wMask = down;
            }
            const wData: Float32Array = wMask.data32F;
            const lapData: Float32Array = lap[l].data32F;
            const accLData: Float32Array = accumLap[l].data32F;
            const accWData: Float32Array = accumWeight[l].data32F;
            for (let p = 0, p3 = 0; p < wData.length; p++, p3 += 3) {
              const wt = wData[p];
              if (wt < 1e-4) continue;
              accLData[p3] += lapData[p3] * wt;
              accLData[p3 + 1] += lapData[p3 + 1] * wt;
              accLData[p3 + 2] += lapData[p3 + 2] * wt;
              accWData[p] += wt;
            }
          }

          if (bestFrameIndex) {
            bestFrameIndex.set(dmapWinners);
          }
        } else {
          // 'pyramid' mode: High-selectivity SML+Tenengrad power-weighted fusion per pyramid level
          for (let l = 0; l < levels; l++) {
            const isBase = l === levels - 1;
            const energy = computeLevelEnergy(cv, lap[l], gauss[l], isBase, scope);
            const eData: Float32Array = energy.data32F;
            const lapData: Float32Array = lap[l].data32F;
            const accLData: Float32Array = accumLap[l].data32F;
            const accWData: Float32Array = accumWeight[l].data32F;
            const power = isBase ? 2.5 : Math.max(4.0, 7.0 - l * 0.65);

            if (l === 0) {
              for (let p = 0, p3 = 0; p < eData.length; p++, p3 += 3) {
                const e = eData[p];
                if (e > bestFineEnergy[p]) {
                  bestFineEnergy[p] = e;
                  if (bestFrameIndex) bestFrameIndex[p] = i;
                }
                const wt = fastPow(e * 40.0 + 1e-6, power);
                accLData[p3] += lapData[p3] * wt;
                accLData[p3 + 1] += lapData[p3 + 1] * wt;
                accLData[p3 + 2] += lapData[p3 + 2] * wt;
                accWData[p] += wt;
              }
            } else {
              for (let p = 0, p3 = 0; p < eData.length; p++, p3 += 3) {
                const wt = fastPow(eData[p] * 40.0 + 1e-6, power);
                accLData[p3] += lapData[p3] * wt;
                accLData[p3 + 1] += lapData[p3 + 1] * wt;
                accLData[p3 + 2] += lapData[p3 + 2] * wt;
                accWData[p] += wt;
              }
            }
          }
        }
      } finally {
        scope.dispose();
      }
      donePasses++;
      onFrameDone?.(donePasses, totalPasses);
    }

    // Normalize each pyramid level in-place by accumulated weight and reconstruct
    const finalScope = new MatScope();
    try {
      for (let l = 0; l < levels; l++) {
        const accLData: Float32Array = accumLap[l].data32F;
        const accWData: Float32Array = accumWeight[l].data32F;
        for (let p = 0, p3 = 0; p < accWData.length; p++, p3 += 3) {
          const inv = 1.0 / (accWData[p] + 1e-6);
          accLData[p3] *= inv;
          accLData[p3 + 1] *= inv;
          accLData[p3 + 2] *= inv;
        }
      }

      const reconstructed = reconstructFromLaplacianPyramid(cv, accumLap, finalScope);
      const rgba = mat32FC3ToRgba(cv, reconstructed);
      const floatRgb = mat32FC3ToFloatRgb(reconstructed);

      let focusMapRgba: Uint8ClampedArray | undefined;
      if (bestFrameIndex) {
        focusMapRgba = new Uint8ClampedArray(width * height * 4);
        for (let p = 0; p < bestFrameIndex.length; p++) {
          const [r, g, b] = frameIndexColor(bestFrameIndex[p], frameCount);
          const o = p * 4;
          focusMapRgba[o] = r;
          focusMapRgba[o + 1] = g;
          focusMapRgba[o + 2] = b;
          focusMapRgba[o + 3] = 255;
        }
      }

      return { rgba, floatRgb, focusMapRgba };
    } finally {
      finalScope.dispose();
    }
  } finally {
    for (const m of accumLap) m.delete();
    for (const m of accumWeight) m.delete();
  }
}

/**
 * Full Focus Stacking pipeline:
 * 1. Alignment & Focus Breathing compensation (ECC + ORB fallback)
 * 2. Common valid ROI calculation
 * 3. True Streaming / Batched-Tile Multi-Scale Laplacian Pyramid Fusion (1 frame in RAM at a time)
 * 4. Focus Map generation
 */
export async function runFocusStack(
  frameCount: number,
  getDecodedFrame: (index: number, maxDim?: number) => Promise<DecodedFrame>,
  options: FocusStackOptions,
  onProgress?: ProgressCallback
): Promise<StackResult> {
  const t0 = performance.now();
  if (frameCount < 2) {
    throw new Error('Для Focus Stacking необходимо минимум 2 фотографии.');
  }

  onProgress?.({ stage: 'Инициализация OpenCV WASM', percent: 3 });
  const cv = await getOpenCV();

  const maxDim = options.quality === 'preview' ? options.previewMaxDim ?? 1600 : undefined;
  const regDecodeMaxDim = maxDim ? Math.min(640, maxDim) : 640;

  let refExif: DecodedFrame['exif'] | undefined;
  let refRawExifDataUrl: string | undefined;
  let fullW = 0;
  let fullH = 0;

  onProgress?.({ stage: 'Выравнивание и компенсация Focus Breathing', percent: 8 });
  const alignment = await alignFocusStackFromFrames(
    cv,
    frameCount,
    async (i) => {
      // Decode at registration resolution (<= 640px) for fast alignment without full-res overhead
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
          `Кадр #${i + 1} имеет разрешение ${fw}×${fh}, отличное от опорного ${fullW}×${fullH}.`
        );
      }
      if (i === Math.floor(frameCount / 2)) {
        refExif = f.exif;
        refRawExifDataUrl = f.rawExifDataUrl;
      }
      return { rgba: f.rgba, width: f.width, height: f.height, fullWidth: fw, fullHeight: fh };
    },
    options.alignment,
    (step, total) => {
      const pct = 8 + Math.round((step / Math.max(1, total)) * 28);
      onProgress?.({
        stage: 'Выравнивание кадров',
        percent: pct,
        detail: `${Math.min(step, total)} / ${total}`,
      });
    }
  );

  const roi: RectROI = alignment.commonROI;
  const memPlan = assessMemoryPlan(roi.width, roi.height, frameCount, options.forceTileSize);
  if (memPlan.warning) {
    onProgress?.({ stage: 'Оценка памяти', percent: 37, detail: memPlan.warning });
  }

  let referenceRgba: Uint8ClampedArray | null = null;
  const roiCacheBudget = !memPlan.isMobile && memPlan.deviceMemoryGb >= 8
    ? 400_000_000
    : memPlan.deviceMemoryGb >= 8
      ? 220_000_000
      : memPlan.isIOS && memPlan.cores >= 6
        ? 160_000_000
        : 96_000_000;
  const canCacheAllRoi = roi.width * roi.height * 4 * frameCount <= roiCacheBudget;
  const alignedCache: Array<Uint8ClampedArray | undefined> | null = canCacheAllRoi
    ? new Array(frameCount)
    : null;

  const getAlignedRoiFrame = async (i: number): Promise<Uint8ClampedArray> => {
    if (i === alignment.referenceIndex && referenceRgba) {
      return referenceRgba;
    }
    if (alignedCache?.[i]) {
      return alignedCache[i]!;
    }
    const f = await getDecodedFrame(i, maxDim);
    const scope = new MatScope();
    try {
      const mat4 = scope.track(cv.matFromArray(f.height, f.width, cv.CV_8UC4, f.rgba));
      const warped = scope.track(
        warpMatToCommonROI(cv, mat4, alignment.matrices[i], fullW, fullH, roi)
      );
      const buf = new Uint8ClampedArray(warped.data);
      if (i === alignment.referenceIndex) {
        referenceRgba = buf;
      }
      if (alignedCache) {
        alignedCache[i] = buf;
      }
      return buf;
    } finally {
      scope.dispose();
    }
  };

  // Ensure referenceRgba is always captured for before/after comparison
  await getAlignedRoiFrame(alignment.referenceIndex);

  const croppedPixels = fullW * fullH - roi.width * roi.height;
  const croppedPercent = Number(((croppedPixels / Math.max(1, fullW * fullH)) * 100).toFixed(1));

  if (!memPlan.useTiling) {
    const fused = await fuseStackStreaming(
      cv,
      frameCount,
      getAlignedRoiFrame,
      roi.width,
      roi.height,
      options,
      true,
      (done, total) => {
        onProgress?.({
          stage: options.algorithm === 'dmap' ? 'Построение карты резкости' : 'Пирамидальное слияние резкости',
          percent: 40 + Math.round((done / Math.max(1, total)) * 56),
          detail: `Проход ${done} из ${total}`,
        });
      }
    );
    onProgress?.({ stage: 'Завершение сборки', percent: 99 });

    return {
      width: roi.width,
      height: roi.height,
      rgba: fused.rgba,
      floatRgb: fused.floatRgb,
      focusMapRgba: fused.focusMapRgba,
      referenceRgba: referenceRgba!,
      cropInfo: {
        originalWidth: fullW,
        originalHeight: fullH,
        roi,
        croppedPercent,
      },
      tiled: false,
      elapsedMs: Math.round(performance.now() - t0),
      exif: refExif,
      sourceJpegDataUrl: refRawExifDataUrl,
    };
  }

  // Batched Streaming Tiled Processing for 12-60+ MP stacks
  const tiles = buildTileGrid(roi.width, roi.height, memPlan.tileSize, memPlan.overlap);
  const finalized = await runStreamingTiledFusion({
    tiles,
    frameCount,
    roiWidth: roi.width,
    roiHeight: roi.height,
    overlap: memPlan.overlap,
    getAlignedRoiFrame,
    fuseTile: (tileFrames, tile) =>
      fuseStackStreaming(
        cv,
        tileFrames.length,
        async (i) => tileFrames[i],
        tile.padWidth,
        tile.padHeight,
        options,
        false
      ),
    onTileDone: (done, total) => {
      onProgress?.({
        stage: 'Потоковое тайловое слияние',
        percent: 42 + Math.round((done / Math.max(1, total)) * 56),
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
    exif: refExif,
    sourceJpegDataUrl: refRawExifDataUrl,
  };
}
