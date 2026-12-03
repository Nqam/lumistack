import type { MemoryPlan } from './types';

export interface TileRect {
  /** Destination region inside full ROI */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Expanded region including overlap padding */
  padX: number;
  padY: number;
  padWidth: number;
  padHeight: number;
  /** Offset of core tile inside padded tile */
  innerX: number;
  innerY: number;
}

/**
 * Evaluates browser device memory, iOS/mobile constraints, and computes safe tiling plan.
 */
export function assessMemoryPlan(
  width: number,
  height: number,
  frameCount: number,
  forceTileSize?: number
): MemoryPlan {
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  const ua = nav?.userAgent ?? '';
  const isIOS = /iPhone|iPad|iPod/i.test(ua);
  const isMobile = isIOS || /Android|Mobile|Silk/i.test(ua);
  const cores = nav?.hardwareConcurrency ?? 4;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const reportedMem = (nav as any)?.deviceMemory as number | undefined;
  // Modern iPhones (6+ cores) have 6-12 GB RAM even though Safari hides deviceMemory
  const deviceMemoryGb = reportedMem ?? (isIOS ? (cores >= 6 ? 6 : 3) : isMobile ? 4 : 8);
  const isFlagshipMobile = isMobile && (deviceMemoryGb >= 8 || (isIOS && cores >= 6));

  // Threshold above which single-shot full-frame float pyramids exceed safe WASM heap
  const tilePixelThreshold = isIOS
    ? (isFlagshipMobile ? 12_500_000 : 6_000_000)
    : isMobile
      ? (deviceMemoryGb >= 8 ? 14_000_000 : 8_000_000)
      : (deviceMemoryGb >= 8 ? 20_000_000 : 12_000_000);
  const totalPixels = width * height;

  let useTiling = forceTileSize ? true : totalPixels > tilePixelThreshold;
  let tileSize = forceTileSize ?? (isMobile ? (isFlagshipMobile ? 1280 : 1024) : (deviceMemoryGb >= 8 ? 1536 : 1280));
  const overlap = Math.min(96, Math.floor(tileSize / 6));

  if (tileSize >= Math.max(width, height) && !forceTileSize) {
    useTiling = false;
  }

  // Estimate peak RAM when streaming 1 frame + pyramid accumulators (bytes)
  const workingPixels = useTiling ? (tileSize + overlap * 2) ** 2 : totalPixels;
  // ~48 bytes/pixel peak inside OpenCV pyramid + output float buffer (12 bytes/px)
  const estimatedPeakMb = Math.round((totalPixels * 16 + workingPixels * 48) / (1024 * 1024));
  const safeBudgetMb = isIOS ? 700 : Math.round(deviceMemoryGb * 350);

  let warning: string | undefined;
  if (totalPixels > 50_000_000 && isIOS) {
    warning = `Большое разрешение (${(totalPixels / 1e6).toFixed(1)} МП, ${frameCount} кадр.): включена потоковая обработка тайлами для стабильной работы iOS Safari.`;
  } else if (estimatedPeakMb > safeBudgetMb) {
    warning = `Высокая нагрузка на память (~${estimatedPeakMb} МБ для ${frameCount} кадров). При необходимости используйте режим «Быстрый предпросмотр».`;
  }

  return {
    isMobile,
    isIOS,
    deviceMemoryGb,
    cores,
    safePixelBudget: tilePixelThreshold,
    useTiling,
    tileSize,
    overlap,
    warning,
  };
}

/**
 * Generates overlapping tile grid covering [0..width) x [0..height).
 */
export function buildTileGrid(width: number, height: number, tileSize: number, overlap: number): TileRect[] {
  const tiles: TileRect[] = [];
  for (let y = 0; y < height; y += tileSize) {
    for (let x = 0; x < width; x += tileSize) {
      const tw = Math.min(tileSize, width - x);
      const th = Math.min(tileSize, height - y);
      const padX = Math.max(0, x - overlap);
      const padY = Math.max(0, y - overlap);
      const padRight = Math.min(width, x + tw + overlap);
      const padBottom = Math.min(height, y + th + overlap);
      tiles.push({
        x,
        y,
        width: tw,
        height: th,
        padX,
        padY,
        padWidth: padRight - padX,
        padHeight: padBottom - padY,
        innerX: x - padX,
        innerY: y - padY,
      });
    }
  }
  return tiles;
}

/**
 * Copies a padded tile from an interleaved RGBA buffer.
 */
export function extractRgbaTile(
  src: Uint8ClampedArray,
  srcWidth: number,
  tile: TileRect
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(tile.padWidth * tile.padHeight * 4);
  for (let row = 0; row < tile.padHeight; row++) {
    const srcOffset = ((tile.padY + row) * srcWidth + tile.padX) * 4;
    const dstOffset = row * tile.padWidth * 4;
    out.set(src.subarray(srcOffset, srcOffset + tile.padWidth * 4), dstOffset);
  }
  return out;
}

/**
 * Writes a processed padded tile into a full-resolution RGBA & optional Float32 RGB output
 * with smooth cosine feathering across overlap boundaries so zero tile seams appear.
 */
export function blendTileIntoOutput(
  tileRgba: Uint8ClampedArray,
  tileFloatRgb: Float32Array | undefined,
  tile: TileRect,
  fullWidth: number,
  fullHeight: number,
  outFloatAccum: Float32Array,
  outWeightAccum: Float32Array,
  overlap: number
): void {
  const pw = tile.padWidth;
  const ph = tile.padHeight;

  for (let py = 0; py < ph; py++) {
    const gy = tile.padY + py;
    if (gy < 0 || gy >= fullHeight) continue;

    // Smooth cosine feather along Y when inside overlap margins
    let wy = 1.0;
    if (tile.padY > 0 && py < overlap) {
      wy = 0.5 - 0.5 * Math.cos((Math.PI * (py + 0.5)) / overlap);
    } else if (tile.padY + ph < fullHeight && py >= ph - overlap) {
      const d = ph - 1 - py;
      wy = 0.5 - 0.5 * Math.cos((Math.PI * (d + 0.5)) / overlap);
    }

    for (let px = 0; px < pw; px++) {
      const gx = tile.padX + px;
      if (gx < 0 || gx >= fullWidth) continue;

      let wx = 1.0;
      if (tile.padX > 0 && px < overlap) {
        wx = 0.5 - 0.5 * Math.cos((Math.PI * (px + 0.5)) / overlap);
      } else if (tile.padX + pw < fullWidth && px >= pw - overlap) {
        const d = pw - 1 - px;
        wx = 0.5 - 0.5 * Math.cos((Math.PI * (d + 0.5)) / overlap);
      }

      const w = Math.max(1e-4, wx * wy);
      const gi = gy * fullWidth + gx;
      const g3 = gi * 3;
      const pi = py * pw + px;

      if (tileFloatRgb) {
        const p3 = pi * 3;
        outFloatAccum[g3] += tileFloatRgb[p3] * w;
        outFloatAccum[g3 + 1] += tileFloatRgb[p3 + 1] * w;
        outFloatAccum[g3 + 2] += tileFloatRgb[p3 + 2] * w;
      } else {
        const p4 = pi * 4;
        outFloatAccum[g3] += (tileRgba[p4] / 255.0) * w;
        outFloatAccum[g3 + 1] += (tileRgba[p4 + 1] / 255.0) * w;
        outFloatAccum[g3 + 2] += (tileRgba[p4 + 2] / 255.0) * w;
      }
      outWeightAccum[gi] += w;
    }
  }
}

export function finalizeTiledAccumulators(
  outFloatAccum: Float32Array,
  outWeightAccum: Float32Array,
  width: number,
  height: number
): { rgba: Uint8ClampedArray; floatRgb: Float32Array } {
  const n = width * height;
  const rgba = new Uint8ClampedArray(n * 4);
  const floatRgb = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const w = outWeightAccum[i] > 0 ? 1.0 / outWeightAccum[i] : 1.0;
    const i3 = i * 3;
    const i4 = i * 4;
    const r = Math.min(1, Math.max(0, outFloatAccum[i3] * w));
    const g = Math.min(1, Math.max(0, outFloatAccum[i3 + 1] * w));
    const b = Math.min(1, Math.max(0, outFloatAccum[i3 + 2] * w));
    floatRgb[i3] = r;
    floatRgb[i3 + 1] = g;
    floatRgb[i3 + 2] = b;
    rgba[i4] = Math.round(r * 255);
    rgba[i4 + 1] = Math.round(g * 255);
    rgba[i4 + 2] = Math.round(b * 255);
    rgba[i4 + 3] = 255;
  }
  return { rgba, floatRgb };
}

/**
 * Executes tiled image fusion in bounded-memory streaming batches so that even
 * 10-30 full-resolution 24-60 MP photos never exceed Web Worker / WASM memory limits.
 */
export async function runStreamingTiledFusion(params: {
  tiles: TileRect[];
  frameCount: number;
  roiWidth: number;
  roiHeight: number;
  overlap: number;
  getAlignedRoiFrame: (frameIdx: number) => Promise<Uint8ClampedArray>;
  fuseTile: (
    tileFrames: Uint8ClampedArray[],
    tile: TileRect,
    tileIdx: number
  ) =>
    | { rgba: Uint8ClampedArray; floatRgb?: Float32Array }
    | Promise<{ rgba: Uint8ClampedArray; floatRgb?: Float32Array }>;
  onTileDone?: (doneCount: number, totalCount: number) => void;
}): Promise<{ rgba: Uint8ClampedArray; floatRgb: Float32Array }> {
  const { tiles, frameCount, roiWidth, roiHeight, overlap, getAlignedRoiFrame, fuseTile, onTileDone } = params;

  const outFloatAccum = new Float32Array(roiWidth * roiHeight * 3);
  const outWeightAccum = new Float32Array(roiWidth * roiHeight);

  const avgTileBytes =
    tiles.length > 0
      ? (tiles.reduce((acc, t) => acc + t.padWidth * t.padHeight, 0) / tiles.length) * 4
      : 4 * 1024 * 1024;
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  const ua = nav?.userAgent ?? '';
  const isIOS = /iPhone|iPad|iPod/i.test(ua);
  const isMobile = isIOS || /Android|Mobile|Silk/i.test(ua);
  const cores = nav?.hardwareConcurrency ?? 4;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const deviceMemoryGb = (nav as any)?.deviceMemory ?? (isIOS ? (cores >= 6 ? 6 : 3) : isMobile ? 4 : 8);
  const maxBatchBytes = isMobile
    ? (deviceMemoryGb >= 8 ? 420_000_000 : isIOS && cores >= 6 ? 280_000_000 : 160_000_000)
    : (deviceMemoryGb >= 8 ? 750_000_000 : 350_000_000);
  const batchSize = Math.max(
    1,
    Math.min(tiles.length, Math.floor(maxBatchBytes / Math.max(1, avgTileBytes * frameCount)))
  );

  let doneCount = 0;
  for (let start = 0; start < tiles.length; start += batchSize) {
    const batch = tiles.slice(start, start + batchSize);
    const batchPatches: Uint8ClampedArray[][] = batch.map(() => new Array<Uint8ClampedArray>(frameCount));

    // Stream each frame once per batch and extract only this batch's tiles
    for (let i = 0; i < frameCount; i++) {
      const frameRoi = await getAlignedRoiFrame(i);
      for (let b = 0; b < batch.length; b++) {
        batchPatches[b][i] = extractRgbaTile(frameRoi, roiWidth, batch[b]);
      }
    }

    for (let b = 0; b < batch.length; b++) {
      const tile = batch[b];
      const fusedTile = await fuseTile(batchPatches[b], tile, start + b);
      // Free tile patches immediately after fusion
      batchPatches[b].length = 0;
      blendTileIntoOutput(
        fusedTile.rgba,
        fusedTile.floatRgb,
        tile,
        roiWidth,
        roiHeight,
        outFloatAccum,
        outWeightAccum,
        overlap
      );
      doneCount++;
      onTileDone?.(doneCount, tiles.length);
    }
  }

  return finalizeTiledAccumulators(outFloatAccum, outWeightAccum, roiWidth, roiHeight);
}
