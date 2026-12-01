import { MatScope, type CV } from './cvLoader';
import type { AlignmentModel, RectROI } from './types';

export interface FocusAlignmentResult {
  /** 3x3 float row-major matrix mapping each frame -> reference frame coordinates */
  matrices: Float64Array[];
  commonROI: RectROI;
  referenceIndex: number;
}

export interface ExposureAlignmentResult {
  shifts: Array<{ dx: number; dy: number }>;
  commonROI: RectROI;
  referenceIndex: number;
}

/**
 * Extracts a downscaled CV_8UC1 grayscale Mat (max side `maxDim`) for fast registration.
 */
function makeDownscaledGray(cv: CV, rgba: Uint8ClampedArray, width: number, height: number, maxDim: number): {
  gray: CV;
  scale: number;
} {
  const mat4 = cv.matFromArray(height, width, cv.CV_8UC4, rgba);
  const grayFull = new cv.Mat();
  try {
    cv.cvtColor(mat4, grayFull, cv.COLOR_RGBA2GRAY);
    const scale = Math.min(1, maxDim / Math.max(width, height));
    if (scale >= 1) {
      return { gray: grayFull.clone(), scale: 1 };
    }
    const dw = Math.max(32, Math.round(width * scale));
    const dh = Math.max(32, Math.round(height * scale));
    const small = new cv.Mat();
    cv.resize(grayFull, small, new cv.Size(dw, dh), 0, 0, cv.INTER_AREA);
    return { gray: small, scale };
  } finally {
    mat4.delete();
    grayFull.delete();
  }
}

/**
 * Scales a 2x3 or 3x3 warp matrix estimated at `scale` resolution back to full resolution.
 */
function scaleWarpMatrixToFull(warp: Float64Array, scale: number): Float64Array {
  if (Math.abs(scale - 1) < 1e-6) return new Float64Array(warp);
  const inv = 1.0 / scale;
  // M_full = S^{-1} * M_small * S, where S = diag(scale, scale, 1)
  return new Float64Array([
    warp[0],
    warp[1],
    warp[2] * inv,
    warp[3],
    warp[4],
    warp[5] * inv,
    warp[6] * scale,
    warp[7] * scale,
    warp[8],
  ]);
}

function warpMatrixToMat3x3(m: Float64Array): Float64Array {
  return m;
}

/**
 * Multiplies two 3x3 row-major matrices: A * B.
 */
export function mulMat3x3(a: Float64Array, b: Float64Array): Float64Array {
  const out = new Float64Array(9);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r * 3 + c] =
        a[r * 3 + 0] * b[0 * 3 + c] +
        a[r * 3 + 1] * b[1 * 3 + c] +
        a[r * 3 + 2] * b[2 * 3 + c];
    }
  }
  return out;
}

function isSaneWarp(m: Float64Array, width: number, height: number): boolean {
  for (let i = 0; i < 9; i++) {
    if (!Number.isFinite(m[i])) return false;
  }
  const det = m[0] * m[4] - m[1] * m[3];
  if (det < 0.88 || det > 1.14) return false;
  if (Math.abs(m[1]) > 0.12 || Math.abs(m[3]) > 0.12) return false;
  if (Math.abs(m[2]) > width * 0.12 || Math.abs(m[5]) > height * 0.12) return false;
  if (Math.abs(m[6]) > 1e-3 || Math.abs(m[7]) > 1e-3) return false;
  return true;
}

/**
 * Aligns two downscaled grayscale frames using OpenCV findTransformECC,
 * falling back to MOTION_TRANSLATION ECC and ORB + BFMatcher + RANSAC Homography if needed.
 * Returns a 3x3 matrix mapping `srcGray` -> `refGray` at downscaled coordinates.
 */
function estimatePairwiseWarp(
  cv: CV,
  refGray: CV,
  srcGray: CV,
  model: Exclude<AlignmentModel, 'none'>
): Float64Array {
  const scope = new MatScope();
  try {
    const w = refGray.cols;
    const h = refGray.rows;
    const isHomography = model === 'homography';
    const motionType = isHomography ? cv.MOTION_HOMOGRAPHY : cv.MOTION_AFFINE;
    const warpMat = scope.track(
      isHomography ? cv.Mat.eye(3, 3, cv.CV_32F) : cv.Mat.eye(2, 3, cv.CV_32F)
    );
    const mask = scope.track(new cv.Mat());
    const critType = (cv.TermCriteria_COUNT ?? 1) + (cv.TermCriteria_EPS ?? 2);
    const criteria = new cv.TermCriteria(critType, 40, 5e-4);

    // Smooth slightly to help ECC converge across focus blur differences
    const refBlur = scope.track(new cv.Mat());
    const srcBlur = scope.track(new cv.Mat());
    cv.GaussianBlur(refGray, refBlur, new cv.Size(5, 5), 1.5);
    cv.GaussianBlur(srcGray, srcBlur, new cv.Size(5, 5), 1.5);

    try {
      const cc = cv.findTransformECC(refBlur, srcBlur, warpMat, motionType, criteria, mask, 5);
      if (Number.isFinite(cc) && cc > 0.45) {
        const d = warpMat.data32F;
        const cand = isHomography
          ? new Float64Array([d[0], d[1], d[2], d[3], d[4], d[5], d[6], d[7], d[8]])
          : new Float64Array([d[0], d[1], d[2], d[3], d[4], d[5], 0, 0, 1]);
        if (isSaneWarp(cand, w, h)) return cand;
      }
    } catch {
      // Fall through to translation ECC
    }

    // Robust translation-only ECC fallback
    try {
      const transMat = scope.track(cv.Mat.eye(2, 3, cv.CV_32F));
      const ccTrans = cv.findTransformECC(
        refBlur,
        srcBlur,
        transMat,
        cv.MOTION_TRANSLATION,
        criteria,
        mask,
        5
      );
      if (Number.isFinite(ccTrans) && ccTrans > 0.45) {
        const d = transMat.data32F;
        const cand = new Float64Array([1, 0, d[2], 0, 1, d[5], 0, 0, 1]);
        if (isSaneWarp(cand, w, h)) return cand;
      }
    } catch {
      // Fall through to ORB + RANSAC
    }

    // Fallback: ORB + BFMatcher + RANSAC
    const orb = scope.track(new cv.ORB(800));
    const kpRef = scope.track(new cv.KeyPointVector());
    const kpSrc = scope.track(new cv.KeyPointVector());
    const desRef = scope.track(new cv.Mat());
    const desSrc = scope.track(new cv.Mat());
    orb.detectAndCompute(refGray, mask, kpRef, desRef);
    orb.detectAndCompute(srcGray, mask, kpSrc, desSrc);

    if (!desRef.empty() && !desSrc.empty() && kpRef.size() >= 8 && kpSrc.size() >= 8) {
      const bf = scope.track(new cv.BFMatcher(cv.NORM_HAMMING, true));
      const matches = scope.track(new cv.DMatchVector());
      bf.match(desSrc, desRef, matches);

      const list: Array<{ qIdx: number; tIdx: number; dist: number }> = [];
      for (let i = 0; i < matches.size(); i++) {
        const m = matches.get(i);
        list.push({ qIdx: m.queryIdx, tIdx: m.trainIdx, dist: m.distance });
      }
      list.sort((a, b) => a.dist - b.dist);
      const keep = list.slice(0, Math.min(80, list.length));

      if (keep.length >= 6) {
        const srcPts = new Float32Array(keep.length * 2);
        const refPts = new Float32Array(keep.length * 2);
        for (let i = 0; i < keep.length; i++) {
          const pS = kpSrc.get(keep[i].qIdx).pt;
          const pR = kpRef.get(keep[i].tIdx).pt;
          srcPts[i * 2] = pS.x;
          srcPts[i * 2 + 1] = pS.y;
          refPts[i * 2] = pR.x;
          refPts[i * 2 + 1] = pR.y;
        }
        const mSrc = scope.track(cv.matFromArray(keep.length, 1, cv.CV_32FC2, srcPts));
        const mRef = scope.track(cv.matFromArray(keep.length, 1, cv.CV_32FC2, refPts));
        const H = scope.track(cv.findHomography(mSrc, mRef, cv.RANSAC, 3.0));
        if (!H.empty() && H.rows === 3 && H.cols === 3) {
          const Hinv = scope.track(new cv.Mat());
          cv.invert(H, Hinv, cv.DECOMP_LU);
          const hd = Hinv.data64F ?? Hinv.data32F;
          const cand = new Float64Array([hd[0], hd[1], hd[2], hd[3], hd[4], hd[5], hd[6], hd[7], hd[8]]);
          if (isSaneWarp(cand, w, h)) return cand;
        }
      }
    }

    return new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  } finally {
    scope.dispose();
  }
}

/**
 * Computes the common valid rectangular ROI across all inverse-warped frames
 * so that zero black border pixels remain with minimal cropping.
 */
export function computeCommonROIFromWarps(
  width: number,
  height: number,
  inverseWarps: Float64Array[]
): RectROI {
  let xMin = 0;
  let yMin = 0;
  let xMax = width;
  let yMax = height;

  // Test the 4 reference corners mapped into each frame's coordinate space via W (ref -> src).
  // Actually, to know where each src frame's boundary lands inside ref, invert W (src -> ref):
  for (const w of inverseWarps) {
    // Invert 3x3 matrix
    const a = w[0], b = w[1], c = w[2];
    const d = w[3], e = w[4], f = w[5];
    const g = w[6], h = w[7], i = w[8];

    const A = e * i - f * h;
    const B = -(d * i - f * g);
    const C = d * h - e * g;
    const D = -(b * i - c * h);
    const E = a * i - c * g;
    const F = -(a * h - b * g);
    const G = b * f - c * e;
    const H = -(a * f - c * d);
    const I = a * e - b * d;
    const det = a * A + b * B + c * C;
    if (Math.abs(det) < 1e-8) continue;

    const inv = [A / det, D / det, G / det, B / det, E / det, H / det, C / det, F / det, I / det];
    const mapPt = (x: number, y: number) => {
      const z = inv[6] * x + inv[7] * y + inv[8];
      return {
        x: (inv[0] * x + inv[1] * y + inv[2]) / z,
        y: (inv[3] * x + inv[4] * y + inv[5]) / z,
      };
    };

    const tl = mapPt(0, 0);
    const tr = mapPt(width - 1, 0);
    const bl = mapPt(0, height - 1);
    const br = mapPt(width - 1, height - 1);

    const left = Math.max(tl.x, bl.x);
    const right = Math.min(tr.x, br.x) + 1;
    const top = Math.max(tl.y, tr.y);
    const bottom = Math.min(bl.y, br.y) + 1;

    xMin = Math.max(xMin, Math.ceil(left));
    yMin = Math.max(yMin, Math.ceil(top));
    xMax = Math.min(xMax, Math.floor(right));
    yMax = Math.min(yMax, Math.floor(bottom));
  }

  // Clamp and ensure valid dimensions
  xMin = Math.max(0, Math.min(width - 16, xMin));
  yMin = Math.max(0, Math.min(height - 16, yMin));
  xMax = Math.max(xMin + 16, Math.min(width, xMax));
  yMax = Math.max(yMin + 16, Math.min(height, yMax));

  return {
    x: xMin,
    y: yMin,
    width: xMax - xMin,
    height: yMax - yMin,
  };
}

export interface AlignmentFrameInput {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  fullWidth?: number;
  fullHeight?: number;
}

/**
 * Aligns a Focus Stacking sequence sequentially (frame i -> i-1 -> ... -> ref)
 * so even large focus breathing / drift across 20+ frames tracks smoothly!
 */
export async function alignFocusStackFromFrames(
  cv: CV,
  frameCount: number,
  getRgbaFrame: (index: number) => Promise<AlignmentFrameInput>,
  model: AlignmentModel,
  onProgress?: (idx: number, total: number) => void
): Promise<FocusAlignmentResult> {
  const referenceIndex = Math.floor(frameCount / 2);
  const identity = new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);

  if (model === 'none' || frameCount <= 1) {
    const ref = await getRgbaFrame(referenceIndex);
    const fw = ref.fullWidth ?? ref.width;
    const fh = ref.fullHeight ?? ref.height;
    return {
      matrices: Array.from({ length: frameCount }, () => new Float64Array(identity)),
      commonROI: { x: 0, y: 0, width: fw, height: fh },
      referenceIndex,
    };
  }

  // Register at max 640px so even 60MP takes ~40ms per pair
  const regMaxDim = 640;
  const grays: Array<{ gray: CV; totalScale: number; fullW: number; fullH: number }> = [];

  try {
    for (let i = 0; i < frameCount; i++) {
      const f = await getRgbaFrame(i);
      const fw = f.fullWidth ?? f.width;
      const fh = f.fullHeight ?? f.height;
      const preScale = f.width / fw;
      const { gray, scale } = makeDownscaledGray(cv, f.rgba, f.width, f.height, regMaxDim);
      grays.push({ gray, totalScale: preScale * scale, fullW: fw, fullH: fh });
      onProgress?.(i + 1, frameCount * 2);
    }

    const matrices: Float64Array[] = new Array(frameCount);
    matrices[referenceIndex] = new Float64Array(identity);

    // Chain alignment outward from reference frame so adjacent frames (minimal blur diff) align best!
    for (let i = referenceIndex - 1; i >= 0; i--) {
      const stepWarp = estimatePairwiseWarp(cv, grays[i + 1].gray, grays[i].gray, model);
      const fullStep = scaleWarpMatrixToFull(stepWarp, grays[i].totalScale);
      matrices[i] = mulMat3x3(fullStep, matrices[i + 1]);
      onProgress?.(frameCount + (referenceIndex - i), frameCount * 2);
    }

    for (let i = referenceIndex + 1; i < frameCount; i++) {
      const stepWarp = estimatePairwiseWarp(cv, grays[i - 1].gray, grays[i].gray, model);
      const fullStep = scaleWarpMatrixToFull(stepWarp, grays[i].totalScale);
      matrices[i] = mulMat3x3(fullStep, matrices[i - 1]);
      onProgress?.(frameCount + i, frameCount * 2);
    }

    const { fullW, fullH } = grays[referenceIndex];
    const commonROI = computeCommonROIFromWarps(fullW, fullH, matrices);
    return { matrices, commonROI, referenceIndex };
  } finally {
    for (const g of grays) {
      try {
        g.gray.delete();
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Applies an inverse warp matrix (ref -> src) to an RGBA or CV_32FC3 image and crops to commonROI.
 */
export function warpMatToCommonROI(
  cv: CV,
  srcMat: CV,
  inverseWarp: Float64Array,
  fullWidth: number,
  fullHeight: number,
  roi: RectROI
): CV {
  const isIdentity =
    Math.abs(inverseWarp[0] - 1) < 1e-5 &&
    Math.abs(inverseWarp[1]) < 1e-5 &&
    Math.abs(inverseWarp[2]) < 1e-2 &&
    Math.abs(inverseWarp[3]) < 1e-5 &&
    Math.abs(inverseWarp[4] - 1) < 1e-5 &&
    Math.abs(inverseWarp[5]) < 1e-2 &&
    Math.abs(inverseWarp[6]) < 1e-7 &&
    Math.abs(inverseWarp[7]) < 1e-7;

  if (isIdentity) {
    if (roi.x === 0 && roi.y === 0 && roi.width === fullWidth && roi.height === fullHeight) {
      return srcMat.clone();
    }
    const view = srcMat.roi(new cv.Rect(roi.x, roi.y, roi.width, roi.height));
    const continuous = new cv.Mat();
    view.copyTo(continuous);
    view.delete();
    return continuous;
  }

  // Shift output coordinates by (roi.x, roi.y): W_roi(x_roi, y_roi) = W(x_roi + roi.x, y_roi + roi.y)
  const shiftT = new Float64Array([1, 0, roi.x, 0, 1, roi.y, 0, 0, 1]);
  const shiftedWarp = mulMat3x3(warpMatrixToMat3x3(inverseWarp), shiftT);

  const dst = new cv.Mat();
  const isAffine = Math.abs(shiftedWarp[6]) < 1e-7 && Math.abs(shiftedWarp[7]) < 1e-7;

  if (isAffine) {
    const M = cv.matFromArray(2, 3, cv.CV_64F, [
      shiftedWarp[0],
      shiftedWarp[1],
      shiftedWarp[2],
      shiftedWarp[3],
      shiftedWarp[4],
      shiftedWarp[5],
    ]);
    try {
      cv.warpAffine(
        srcMat,
        dst,
        M,
        new cv.Size(roi.width, roi.height),
        cv.INTER_LINEAR | cv.WARP_INVERSE_MAP,
        cv.BORDER_REFLECT_101
      );
    } finally {
      M.delete();
    }
  } else {
    const M = cv.matFromArray(3, 3, cv.CV_64F, Array.from(shiftedWarp));
    try {
      cv.warpPerspective(
        srcMat,
        dst,
        M,
        new cv.Size(roi.width, roi.height),
        cv.INTER_LINEAR | cv.WARP_INVERSE_MAP,
        cv.BORDER_REFLECT_101
      );
    } finally {
      M.delete();
    }
  }
  return dst;
}

/**
 * Aligns an Exposure Bracketing stack using Ward's Median Threshold Bitmap (MTB)
 * via OpenCV's AlignMTB.calculateShift, invariant to +/- 4 EV exposure differences.
 */
export async function alignExposureStackFromFrames(
  cv: CV,
  frameCount: number,
  getRgbaFrame: (index: number) => Promise<AlignmentFrameInput>,
  referenceIndex: number,
  enabled: boolean,
  onProgress?: (idx: number, total: number) => void
): Promise<ExposureAlignmentResult> {
  if (!enabled || frameCount <= 1) {
    const ref = await getRgbaFrame(referenceIndex);
    const fw = ref.fullWidth ?? ref.width;
    const fh = ref.fullHeight ?? ref.height;
    return {
      shifts: Array.from({ length: frameCount }, () => ({ dx: 0, dy: 0 })),
      commonROI: { x: 0, y: 0, width: fw, height: fh },
      referenceIndex,
    };
  }

  const scope = new MatScope();
  try {
    const refFrame = await getRgbaFrame(referenceIndex);
    const fullW = refFrame.fullWidth ?? refFrame.width;
    const fullH = refFrame.fullHeight ?? refFrame.height;
    const preScale = refFrame.width / fullW;
    const regMaxDim = 1024;
    const { gray: refGray, scale } = makeDownscaledGray(cv, refFrame.rgba, refFrame.width, refFrame.height, regMaxDim);
    const totalScale = preScale * scale;
    scope.track(refGray);

    const mtb = scope.track(new cv.AlignMTB(5, 4, false));
    const shifts: Array<{ dx: number; dy: number }> = new Array(frameCount);

    let minX = 0;
    let minY = 0;
    let maxX = fullW;
    let maxY = fullH;

    for (let i = 0; i < frameCount; i++) {
      if (i === referenceIndex) {
        shifts[i] = { dx: 0, dy: 0 };
        onProgress?.(i + 1, frameCount);
        continue;
      }
      const f = await getRgbaFrame(i);
      const { gray } = makeDownscaledGray(cv, f.rgba, f.width, f.height, regMaxDim);
      try {
        const s = mtb.calculateShift(refGray, gray);
        let dx = Math.round(s.x / totalScale);
        let dy = Math.round(s.y / totalScale);

        if (Math.abs(dx) > fullW * 0.08 || Math.abs(dy) > fullH * 0.08) {
          dx = 0;
          dy = 0;
        }
        shifts[i] = { dx, dy };

        minX = Math.max(minX, Math.max(0, dx));
        minY = Math.max(minY, Math.max(0, dy));
        maxX = Math.min(maxX, Math.min(fullW, fullW + dx));
        maxY = Math.min(maxY, Math.min(fullH, fullH + dy));
      } finally {
        gray.delete();
      }
      onProgress?.(i + 1, frameCount);
    }

    const commonROI: RectROI = {
      x: Math.max(0, minX),
      y: Math.max(0, minY),
      width: Math.max(16, maxX - Math.max(0, minX)),
      height: Math.max(16, maxY - Math.max(0, minY)),
    };

    return { shifts, commonROI, referenceIndex };
  } finally {
    scope.dispose();
  }
}

/**
 * Translates an RGBA/CV_32FC3 Mat by (dx, dy) and crops to commonROI.
 */
export function shiftMatToCommonROI(
  cv: CV,
  srcMat: CV,
  dx: number,
  dy: number,
  fullWidth: number,
  fullHeight: number,
  roi: RectROI
): CV {
  if (dx === 0 && dy === 0) {
    if (roi.x === 0 && roi.y === 0 && roi.width === fullWidth && roi.height === fullHeight) {
      return srcMat.clone();
    }
    const view = srcMat.roi(new cv.Rect(roi.x, roi.y, roi.width, roi.height));
    const continuous = new cv.Mat();
    view.copyTo(continuous);
    view.delete();
    return continuous;
  }

  // Map output ROI coordinates (x_roi, y_roi) -> ref (x_roi + roi.x, y_roi + roi.y) -> src (x_ref - dx, y_ref - dy)
  const M = cv.matFromArray(2, 3, cv.CV_64F, [1, 0, dx - roi.x, 0, 1, dy - roi.y]);
  const dst = new cv.Mat();
  try {
    cv.warpAffine(
      srcMat,
      dst,
      M,
      new cv.Size(roi.width, roi.height),
      cv.INTER_LINEAR,
      cv.BORDER_REFLECT_101
    );
    return dst;
  } finally {
    M.delete();
  }
}
