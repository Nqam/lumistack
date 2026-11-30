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
  blendTileIntoOutput,
  buildTileGrid,
  extractRgbaTile,
  finalizeTiledAccumulators,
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

/**
 * Computes smoothed 1-channel focus energy CV_32FC1 for a pyramid level (Laplacian + Sobel gradient).
 */
function computeLevelEnergy(cv: CV, lapLevel: CV, gaussLevel: CV, isBase: boolean, scope: MatScope): CV {
  const gray = scope.track(new cv.Mat());
  cv.cvtColor(gaussLevel, gray, cv.COLOR_RGB2GRAY);

  const gx = scope.track(new cv.Mat());
  const gy = scope.track(new cv.Mat());
  cv.Sobel(gray, gx, cv.CV_32F, 1, 0, 3);
  cv.Sobel(gray, gy, cv.CV_32F, 0, 1, 3);

  const absGx = scope.track(new cv.Mat());
  const absGy = scope.track(new cv.Mat());
  cv.absdiff(gx, scope.track(cv.Mat.zeros(gx.rows, gx.cols, cv.CV_32F)), absGx);
  cv.absdiff(gy, scope.track(cv.Mat.zeros(gy.rows, gy.cols, cv.CV_32F)), absGy);

  const grad = scope.track(new cv.Mat());
  cv.add(absGx, absGy, grad);

  let combined: CV;
  if (isBase) {
    combined = grad;
  } else {
    // Include multi-channel Laplacian magnitude so chromatic fine details also contribute
    const channels = scope.track(new cv.MatVector());
    cv.split(lapLevel, channels);
    const lapSum = scope.track(cv.Mat.zeros(lapLevel.rows, lapLevel.cols, cv.CV_32F));
    const zero = scope.track(cv.Mat.zeros(lapLevel.rows, lapLevel.cols, cv.CV_32F));
    for (let c = 0; c < 3; c++) {
      const ch = scope.track(channels.get(c));
      const absC = scope.track(new cv.Mat());
      cv.absdiff(ch, zero, absC);
      cv.add(lapSum, absC, lapSum);
    }
    combined = scope.track(new cv.Mat());
    cv.addWeighted(lapSum, 1.0, grad, 0.35, 0.0, combined);
  }

  // Gaussian spatial smoothing suppresses sensor noise spikes and prevents halos
  const smooth = scope.track(new cv.Mat());
  cv.GaussianBlur(combined, smooth, new cv.Size(5, 5), 1.3);
  return smooth;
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
function fuseStackInMemory(
  cv: CV,
  alignedFramesRgba: Uint8ClampedArray[],
  width: number,
  height: number,
  options: FocusStackOptions,
  buildFocusMap: boolean
): { rgba: Uint8ClampedArray; floatRgb: Float32Array; focusMapRgba?: Uint8ClampedArray } {
  const levels = choosePyramidLevels(width, height);
  const frameCount = alignedFramesRgba.length;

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
    if (options.algorithm === 'dmap') {
      dmapWinners = new Uint16Array(width * height);
      const maxScore = new Float32Array(width * height);
      for (let i = 0; i < frameCount; i++) {
        const scope = new MatScope();
        try {
          const mat = scope.track(rgbaToMat32FC3(cv, alignedFramesRgba[i], width, height));
          const gray = scope.track(new cv.Mat());
          cv.cvtColor(mat, gray, cv.COLOR_RGB2GRAY);
          const lap = scope.track(new cv.Mat());
          cv.Laplacian(gray, lap, cv.CV_32F, 3);
          const absLap = scope.track(new cv.Mat());
          cv.absdiff(lap, scope.track(cv.Mat.zeros(height, width, cv.CV_32F)), absLap);
          const smooth = scope.track(new cv.Mat());
          const k = (options.smoothRadius ?? 3) * 2 + 3;
          cv.GaussianBlur(absLap, smooth, new cv.Size(k, k), 2.0);
          const data: Float32Array = smooth.data32F;
          for (let p = 0; p < data.length; p++) {
            if (data[p] > maxScore[p]) {
              maxScore[p] = data[p];
              dmapWinners[p] = i;
            }
          }
        } finally {
          scope.dispose();
        }
      }
    }

    for (let i = 0; i < frameCount; i++) {
      const scope = new MatScope();
      try {
        const mat32f3 = scope.track(rgbaToMat32FC3(cv, alignedFramesRgba[i], width, height));
        const { gauss, lap } = buildLaplacianPyramid(cv, mat32f3, levels, scope);

        if (options.algorithm === 'dmap' && dmapWinners) {
          // Binary winner mask for frame i -> Gaussian-smoothed weight pyramid
          const maskData = new Float32Array(width * height);
          for (let p = 0; p < maskData.length; p++) {
            maskData[p] = dmapWinners[p] === i ? 1.0 : 0.0;
          }
          const maskMat = scope.track(cv.matFromArray(height, width, cv.CV_32F, maskData));
          const smoothMask = scope.track(new cv.Mat());
          cv.GaussianBlur(maskMat, smoothMask, new cv.Size(11, 11), 3.0);

          let wMask = smoothMask;
          for (let l = 0; l < levels; l++) {
            if (l > 0) {
              const down = scope.track(new cv.Mat());
              cv.pyrDown(wMask, down);
              wMask = down;
            }
            const w3 = scope.track(new cv.Mat());
            const wVec = scope.track(new cv.MatVector());
            wVec.push_back(wMask);
            wVec.push_back(wMask);
            wVec.push_back(wMask);
            cv.merge(wVec, w3);

            const weighted = scope.track(new cv.Mat());
            cv.multiply(lap[l], w3, weighted);
            cv.add(accumLap[l], weighted, accumLap[l]);
            cv.add(accumWeight[l], wMask, accumWeight[l]);
          }

          if (bestFrameIndex) {
            bestFrameIndex.set(dmapWinners);
          }
        } else {
          // 'pyramid' mode: Power-weighted energy fusion per pyramid level
          // Fine levels use higher exponent (sharpest wins cleanly), coarse levels blend smoothly
          for (let l = 0; l < levels; l++) {
            const isBase = l === levels - 1;
            const energy = computeLevelEnergy(cv, lap[l], gauss[l], isBase, scope);
            const eData: Float32Array = energy.data32F;

            if (l === 0) {
              for (let p = 0; p < eData.length; p++) {
                if (eData[p] > bestFineEnergy[p]) {
                  bestFineEnergy[p] = eData[p];
                  if (bestFrameIndex) bestFrameIndex[p] = i;
                }
              }
            }

            // Power weight: fine levels p=5 (dominant sharp plane, smooth tie-breaking), base level p=1.5
            const power = isBase ? 1.5 : Math.max(2.5, 5.5 - l * 0.5);
            const wArr = new Float32Array(eData.length);
            for (let p = 0; p < eData.length; p++) {
              // Scale energy before pow to avoid underflow on smooth areas
              const scaled = eData[p] * 20.0 + 1e-3;
              wArr[p] = Math.pow(scaled, power);
            }

            const wMat = scope.track(cv.matFromArray(energy.rows, energy.cols, cv.CV_32F, wArr));
            const wVec = scope.track(new cv.MatVector());
            wVec.push_back(wMat);
            wVec.push_back(wMat);
            wVec.push_back(wMat);
            const w3 = scope.track(new cv.Mat());
            cv.merge(wVec, w3);

            const weighted = scope.track(new cv.Mat());
            cv.multiply(lap[l], w3, weighted);
            cv.add(accumLap[l], weighted, accumLap[l]);
            cv.add(accumWeight[l], wMat, accumWeight[l]);
          }
        }
      } finally {
        scope.dispose();
      }
    }

    // Normalize each pyramid level by accumulated weight and reconstruct
    const finalScope = new MatScope();
    try {
      const normalizedLap: CV[] = [];
      for (let l = 0; l < levels; l++) {
        const wSafe = finalScope.track(new cv.Mat());
        const eps = finalScope.track(new cv.Mat(accumWeight[l].rows, accumWeight[l].cols, cv.CV_32F, new cv.Scalar(1e-6)));
        cv.add(accumWeight[l], eps, wSafe);

        const wVec = finalScope.track(new cv.MatVector());
        wVec.push_back(wSafe);
        wVec.push_back(wSafe);
        wVec.push_back(wSafe);
        const w3 = finalScope.track(new cv.Mat());
        cv.merge(wVec, w3);

        const norm = finalScope.track(new cv.Mat());
        cv.divide(accumLap[l], w3, norm);
        normalizedLap.push(norm);
      }

      const reconstructed = reconstructFromLaplacianPyramid(cv, normalizedLap, finalScope);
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
 * 3. Streaming / Tiled Multi-Scale Laplacian Pyramid Fusion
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
  const cachedFrames = new Map<number, DecodedFrame>();

  const loadFrame = async (idx: number): Promise<DecodedFrame> => {
    const existing = cachedFrames.get(idx);
    if (existing) return existing;
    const decoded = await getDecodedFrame(idx, maxDim);
    // Keep cache bounded when stack is huge
    if (cachedFrames.size >= 4) {
      const oldestKey = cachedFrames.keys().next().value;
      if (oldestKey !== undefined) cachedFrames.delete(oldestKey);
    }
    cachedFrames.set(idx, decoded);
    return decoded;
  };

  onProgress?.({ stage: 'Выравнивание и компенсация Focus Breathing', percent: 8 });
  const alignment = await alignFocusStackFromFrames(
    cv,
    frameCount,
    async (i) => {
      const f = await loadFrame(i);
      return { rgba: f.rgba, width: f.width, height: f.height };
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

  const firstFrame = await loadFrame(alignment.referenceIndex);
  const fullW = firstFrame.width;
  const fullH = firstFrame.height;
  const roi: RectROI = alignment.commonROI;

  const memPlan = assessMemoryPlan(roi.width, roi.height, frameCount, options.forceTileSize);
  if (memPlan.warning) {
    onProgress?.({ stage: 'Оценка памяти', percent: 37, detail: memPlan.warning });
  }

  onProgress?.({ stage: 'Подготовка и кадрирование в общую область', percent: 38 });
  const alignedRois: Uint8ClampedArray[] = [];
  for (let i = 0; i < frameCount; i++) {
    const f = await loadFrame(i);
    if (f.width !== fullW || f.height !== fullH) {
      throw new Error(
        `Кадр #${i + 1} имеет разрешение ${f.width}×${f.height}, отличное от опорного ${fullW}×${fullH}.`
      );
    }
    const scope = new MatScope();
    try {
      const mat4 = scope.track(cv.matFromArray(f.height, f.width, cv.CV_8UC4, f.rgba));
      const warped = scope.track(
        warpMatToCommonROI(cv, mat4, alignment.matrices[i], fullW, fullH, roi)
      );
      alignedRois.push(new Uint8ClampedArray(warped.data));
    } finally {
      scope.dispose();
    }
    onProgress?.({
      stage: 'Применение трансформаций выравнивания',
      percent: 38 + Math.round(((i + 1) / frameCount) * 18),
      detail: `Кадр ${i + 1} из ${frameCount}`,
    });
  }
  cachedFrames.clear();

  const referenceRgba = new Uint8ClampedArray(alignedRois[alignment.referenceIndex]);
  const croppedPixels = fullW * fullH - roi.width * roi.height;
  const croppedPercent = Number(((croppedPixels / Math.max(1, fullW * fullH)) * 100).toFixed(1));

  if (!memPlan.useTiling) {
    onProgress?.({
      stage: options.algorithm === 'dmap' ? 'Построение карты резкости' : 'Пирамидальное слияние резкости',
      percent: 62,
    });
    const fused = fuseStackInMemory(cv, alignedRois, roi.width, roi.height, options, true);
    onProgress?.({ stage: 'Завершение сборки', percent: 98 });

    return {
      width: roi.width,
      height: roi.height,
      rgba: fused.rgba,
      floatRgb: fused.floatRgb,
      focusMapRgba: fused.focusMapRgba,
      referenceRgba,
      cropInfo: {
        originalWidth: fullW,
        originalHeight: fullH,
        roi,
        croppedPercent,
      },
      tiled: false,
      elapsedMs: Math.round(performance.now() - t0),
      exif: firstFrame.exif,
      sourceJpegDataUrl: firstFrame.rawExifDataUrl,
    };
  }

  // Tiled Processing for 24-60+ MP images
  const tiles = buildTileGrid(roi.width, roi.height, memPlan.tileSize, memPlan.overlap);
  const outFloatAccum = new Float32Array(roi.width * roi.height * 3);
  const outWeightAccum = new Float32Array(roi.width * roi.height);

  for (let t = 0; t < tiles.length; t++) {
    const tile = tiles[t];
    const tileFrames = alignedRois.map((buf) => extractRgbaTile(buf, roi.width, tile));
    const fusedTile = fuseStackInMemory(cv, tileFrames, tile.padWidth, tile.padHeight, options, false);
    blendTileIntoOutput(
      fusedTile.rgba,
      fusedTile.floatRgb,
      tile,
      roi.width,
      roi.height,
      outFloatAccum,
      outWeightAccum,
      memPlan.overlap
    );
    onProgress?.({
      stage: 'Тайловое слияние высокого разрешения',
      percent: 58 + Math.round(((t + 1) / tiles.length) * 38),
      detail: `Тайл ${t + 1} из ${tiles.length} (${tile.padWidth}×${tile.padHeight})`,
    });
  }

  const finalized = finalizeTiledAccumulators(outFloatAccum, outWeightAccum, roi.width, roi.height);
  onProgress?.({ stage: 'Готово', percent: 100 });

  return {
    width: roi.width,
    height: roi.height,
    rgba: finalized.rgba,
    floatRgb: finalized.floatRgb,
    referenceRgba,
    cropInfo: {
      originalWidth: fullW,
      originalHeight: fullH,
      roi,
      croppedPercent,
    },
    tiled: true,
    elapsedMs: Math.round(performance.now() - t0),
    exif: firstFrame.exif,
    sourceJpegDataUrl: firstFrame.rawExifDataUrl,
  };
}
