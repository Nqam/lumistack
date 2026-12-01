/**
 * Fast O(N) separable sliding-window box filter & Guided Image Filter (He et al. 2010 / Li et al. 2013).
 * Runs in pure Float32Array with zero OpenCV Mat allocations for artifact-free edge-aware weight smoothing.
 */

function boxFilter1Channel(
  src: Float32Array,
  width: number,
  height: number,
  radius: number,
  tmp: Float32Array,
  dst: Float32Array
): void {
  const r = Math.max(1, Math.min(radius, Math.floor(Math.min(width, height) / 2) - 1));
  if (r < 1) {
    dst.set(src);
    return;
  }

  // Horizontal pass: src -> tmp
  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    let sum = 0;
    // Initial window [-r .. r] clamped to [0 .. width-1]
    for (let dx = -r; dx <= r; dx++) {
      const cx = dx < 0 ? 0 : dx >= width ? width - 1 : dx;
      sum += src[rowOff + cx];
    }
    const winSize = 2 * r + 1;
    tmp[rowOff] = sum / winSize;

    for (let x = 1; x < width; x++) {
      const addX = x + r < width ? x + r : width - 1;
      const subX = x - r - 1 >= 0 ? x - r - 1 : 0;
      sum += src[rowOff + addX] - src[rowOff + subX];
      tmp[rowOff + x] = sum / winSize;
    }
  }

  // Vertical pass: tmp -> dst
  const winSize = 2 * r + 1;
  const invWin = 1.0 / winSize;
  for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let dy = -r; dy <= r; dy++) {
      const cy = dy < 0 ? 0 : dy >= height ? height - 1 : dy;
      sum += tmp[cy * width + x];
    }
    dst[x] = sum * invWin;

    for (let y = 1; y < height; y++) {
      const addY = y + r < height ? y + r : height - 1;
      const subY = y - r - 1 >= 0 ? y - r - 1 : 0;
      sum += tmp[addY * width + x] - tmp[subY * width + x];
      dst[y * width + x] = sum * invWin;
    }
  }
}

export interface GuidedFilterContext {
  width: number;
  height: number;
  guide: Float32Array;
  meanI: Float32Array;
  varI: Float32Array;
  tmp: Float32Array;
  meanP: Float32Array;
  corrIp: Float32Array;
  a: Float32Array;
  b: Float32Array;
  meanA: Float32Array;
  meanB: Float32Array;
  radius: number;
  eps: number;
}

/**
 * Precomputes guide image statistics (meanI, varI) once per frame so multiple weight maps
 * or scales can be filtered with minimal work.
 */
export function createGuidedFilterContext(
  guide: Float32Array,
  width: number,
  height: number,
  radius: number,
  eps: number
): GuidedFilterContext {
  const n = width * height;
  const tmp = new Float32Array(n);
  const meanI = new Float32Array(n);
  const corrII = new Float32Array(n);
  const ii = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const v = guide[i];
    ii[i] = v * v;
  }

  boxFilter1Channel(guide, width, height, radius, tmp, meanI);
  boxFilter1Channel(ii, width, height, radius, tmp, corrII);

  const varI = ii; // reuse buffer
  for (let i = 0; i < n; i++) {
    const m = meanI[i];
    const v = corrII[i] - m * m;
    varI[i] = v > 0 ? v : 0;
  }

  return {
    width,
    height,
    guide,
    meanI,
    varI,
    tmp,
    meanP: corrII, // reuse buffer
    corrIp: new Float32Array(n),
    a: new Float32Array(n),
    b: new Float32Array(n),
    meanA: new Float32Array(n),
    meanB: new Float32Array(n),
    radius,
    eps,
  };
}

/**
 * Runs edge-preserving Guided Filter on `p` using precomputed `ctx`, writing clamped [0..1] result into `out`.
 */
export function applyGuidedFilter(
  ctx: GuidedFilterContext,
  p: Float32Array,
  out: Float32Array
): void {
  const { width, height, guide, meanI, varI, tmp, meanP, corrIp, a, b, meanA, meanB, radius, eps } = ctx;
  const n = width * height;

  for (let i = 0; i < n; i++) {
    a[i] = guide[i] * p[i];
  }

  boxFilter1Channel(p, width, height, radius, tmp, meanP);
  boxFilter1Channel(a, width, height, radius, tmp, corrIp);

  for (let i = 0; i < n; i++) {
    const covIp = corrIp[i] - meanI[i] * meanP[i];
    const ai = covIp / (varI[i] + eps);
    a[i] = ai;
    b[i] = meanP[i] - ai * meanI[i];
  }

  boxFilter1Channel(a, width, height, radius, tmp, meanA);
  boxFilter1Channel(b, width, height, radius, tmp, meanB);

  for (let i = 0; i < n; i++) {
    const q = meanA[i] * guide[i] + meanB[i];
    out[i] = q < 0 ? 0 : q > 1 ? 1 : q;
  }
}

/**
 * Fast 2-pass tent/box blur for 3-channel interleaved Float32 RGB [0..1] (base/detail decomposition).
 */
export function boxBlurRgb3(
  src: Float32Array,
  width: number,
  height: number,
  radius: number,
  dst: Float32Array
): void {
  const r = Math.max(1, Math.min(radius, Math.floor(Math.min(width, height) / 2) - 1));
  if (r < 1) {
    dst.set(src);
    return;
  }
  const tmp = new Float32Array(width * height * 3);
  const winSize = 2 * r + 1;
  const invWin = 1.0 / winSize;

  // Horizontal
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sr = 0, sg = 0, sb = 0;
    for (let dx = -r; dx <= r; dx++) {
      const cx = dx < 0 ? 0 : dx >= width ? width - 1 : dx;
      const o = (row + cx) * 3;
      sr += src[o];
      sg += src[o + 1];
      sb += src[o + 2];
    }
    const d0 = row * 3;
    tmp[d0] = sr * invWin;
    tmp[d0 + 1] = sg * invWin;
    tmp[d0 + 2] = sb * invWin;

    for (let x = 1; x < width; x++) {
      const addX = x + r < width ? x + r : width - 1;
      const subX = x - r - 1 >= 0 ? x - r - 1 : 0;
      const oa = (row + addX) * 3;
      const os = (row + subX) * 3;
      sr += src[oa] - src[os];
      sg += src[oa + 1] - src[os + 1];
      sb += src[oa + 2] - src[os + 2];
      const o = (row + x) * 3;
      tmp[o] = sr * invWin;
      tmp[o + 1] = sg * invWin;
      tmp[o + 2] = sb * invWin;
    }
  }

  // Vertical
  for (let x = 0; x < width; x++) {
    let sr = 0, sg = 0, sb = 0;
    for (let dy = -r; dy <= r; dy++) {
      const cy = dy < 0 ? 0 : dy >= height ? height - 1 : dy;
      const o = (cy * width + x) * 3;
      sr += tmp[o];
      sg += tmp[o + 1];
      sb += tmp[o + 2];
    }
    const d0 = x * 3;
    dst[d0] = sr * invWin;
    dst[d0 + 1] = sg * invWin;
    dst[d0 + 2] = sb * invWin;

    for (let y = 1; y < height; y++) {
      const addY = y + r < height ? y + r : height - 1;
      const subY = y - r - 1 >= 0 ? y - r - 1 : 0;
      const oa = (addY * width + x) * 3;
      const os = (subY * width + x) * 3;
      sr += tmp[oa] - tmp[os];
      sg += tmp[oa + 1] - tmp[os + 1];
      sb += tmp[oa + 2] - tmp[os + 2];
      const o = (y * width + x) * 3;
      dst[o] = sr * invWin;
      dst[o + 1] = sg * invWin;
      dst[o + 2] = sb * invWin;
    }
  }
}
