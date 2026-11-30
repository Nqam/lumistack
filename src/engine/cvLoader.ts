// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type CV = any;

let cvPromise: Promise<CV> | null = null;
let cvInstance: CV | null = null;

export function getCachedOpenCV(): CV | null {
  return cvInstance;
}

export function formatOpenCvError(err: unknown): string {
  if (typeof err === 'number' && cvInstance && typeof cvInstance.exceptionFromPtr === 'function') {
    try {
      const info = cvInstance.exceptionFromPtr(err);
      if (info?.msg) return String(info.msg);
    } catch {
      // ignore pointer decode failure
    }
  }
  return err instanceof Error ? err.message : String(err);
}

/**
 * Loads and caches @techstark/opencv-js in browser, Web Worker, or Node.js.
 * In browser/Worker contexts, loads the raw UMD opencv.js asset directly to avoid
 * Rolldown CJS-to-ESM Promise proxy issues (`Promise.prototype.then called on incompatible receiver`).
 */
export async function getOpenCV(opencvUrl?: string): Promise<CV> {
  if (cvInstance) return cvInstance;
  if (cvPromise) return cvPromise;

  cvPromise = (async () => {
    try {
      const nodeProcess = (globalThis as { process?: { versions?: { node?: string } } }).process;
      const isNode = Boolean(nodeProcess?.versions?.node);

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let raw: any;
      if (isNode) {
        const modName = '@techstark/opencv-js';
        const mod = await import(/* @vite-ignore */ modName);
        raw = (mod as { default?: unknown }).default ?? mod;
      } else {
        const base = import.meta.env.BASE_URL || './';
        const fallbackUrl = new URL(
          base.startsWith('/') ? `${base}vendor/opencv.js` : '../vendor/opencv.js',
          self.location.href
        ).href;
        const url = opencvUrl ?? fallbackUrl;
        const resp = await fetch(url);
        if (!resp.ok) {
          throw new Error(`Не удалось загрузить OpenCV.js (${resp.status} ${url})`);
        }
        const code = await resp.text();
        const fakeModule: { exports: unknown } = { exports: {} };
        const runner = new Function('module', 'exports', code);
        runner(fakeModule, fakeModule.exports);
        raw = fakeModule.exports;
      }

      let resolved: CV;
      if (raw instanceof Promise || typeof raw?.then === 'function') {
        resolved = await raw;
      } else if (typeof raw === 'function') {
        resolved = await raw();
      } else if (raw?.Mat) {
        resolved = raw;
      } else {
        resolved = await new Promise<CV>((resolve) => {
          raw.onRuntimeInitialized = () => resolve(raw);
        });
      }

      if (!resolved || typeof resolved.Mat !== 'function') {
        throw new Error('OpenCV.js WASM runtime failed to initialize');
      }

      cvInstance = resolved;
      return resolved;
    } catch (err) {
      cvPromise = null;
      throw err;
    }
  })();

  return cvPromise;
}

/**
 * Deterministic WASM heap manager for OpenCV Mat and MatVector instances.
 * Every tracked object is deleted in reverse allocation order inside dispose().
 */
export class MatScope {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private items: Array<{ delete: () => void }> = [];

  track<T extends { delete: () => void }>(item: T): T {
    this.items.push(item);
    return item;
  }

  dispose(): void {
    for (let i = this.items.length - 1; i >= 0; i--) {
      try {
        this.items[i].delete();
      } catch {
        // Already deleted manually
      }
    }
    this.items.length = 0;
  }
}

/**
 * Converts RGBA Uint8ClampedArray [0..255] into a CV_32FC3 BGR/RGB Mat normalized to [0..1].
 * Keeps channel order R, G, B consistently across the pipeline.
 */
export function rgbaToMat32FC3(cv: CV, rgba: Uint8ClampedArray, width: number, height: number): CV {
  const mat8u4 = cv.matFromArray(height, width, cv.CV_8UC4, rgba);
  const mat8u3 = new cv.Mat();
  const mat32f3 = new cv.Mat();
  try {
    cv.cvtColor(mat8u4, mat8u3, cv.COLOR_RGBA2RGB);
    mat8u3.convertTo(mat32f3, cv.CV_32FC3, 1.0 / 255.0);
    return mat32f3;
  } finally {
    mat8u4.delete();
    mat8u3.delete();
  }
}

/**
 * Converts Float32 RGB [0..1] interleaved buffer (3 channels) into CV_32FC3 Mat.
 */
export function floatRgbToMat32FC3(cv: CV, rgb: Float32Array, width: number, height: number): CV {
  return cv.matFromArray(height, width, cv.CV_32FC3, rgb);
}

/**
 * Converts CV_32FC3 [0..1] Mat into RGBA Uint8ClampedArray [0..255].
 */
export function mat32FC3ToRgba(cv: CV, mat32f3: CV): Uint8ClampedArray {
  const clamped = new cv.Mat();
  const mat8u3 = new cv.Mat();
  const mat8u4 = new cv.Mat();
  try {
    // Clamp [0, 1] safely before 8-bit conversion
    const rows = mat32f3.rows;
    const cols = mat32f3.cols;
    const srcData: Float32Array = mat32f3.data32F;
    const out = new Uint8ClampedArray(rows * cols * 4);
    for (let i = 0, p = 0; i < rows * cols; i++, p += 3) {
      const o = i * 4;
      const r = srcData[p] * 255.0;
      const g = srcData[p + 1] * 255.0;
      const b = srcData[p + 2] * 255.0;
      out[o] = r < 0 ? 0 : r > 255 ? 255 : Math.round(r);
      out[o + 1] = g < 0 ? 0 : g > 255 ? 255 : Math.round(g);
      out[o + 2] = b < 0 ? 0 : b > 255 ? 255 : Math.round(b);
      out[o + 3] = 255;
    }
    return out;
  } finally {
    clamped.delete();
    mat8u3.delete();
    mat8u4.delete();
  }
}

/**
 * Extracts a copy of CV_32FC3 pixel data as Float32Array (3 channels, clamped to [0..1]).
 */
export function mat32FC3ToFloatRgb(mat32f3: CV): Float32Array {
  const src: Float32Array = mat32f3.data32F;
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i++) {
    const v = src[i];
    out[i] = v < 0 ? 0 : v > 1 ? 1 : Number.isFinite(v) ? v : 0;
  }
  return out;
}
