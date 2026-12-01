import { formatOpenCvError, getOpenCV } from '../engine/cvLoader';
import { decodeFrame } from '../engine/decoder';
import { runFocusStack } from '../engine/focusStack';
import { runHdrMerge } from '../engine/hdrMerge';
import type {
  FocusStackOptions,
  HdrMergeOptions,
  ProgressEvent,
  StackResult,
} from '../engine/types';

export type WorkerRequest =
  | {
      id: string;
      type: 'PRELOAD';
      opencvUrl?: string;
    }
  | {
      id: string;
      type: 'FOCUS_STACK';
      files: File[];
      options: FocusStackOptions;
      opencvUrl?: string;
    }
  | {
      id: string;
      type: 'HDR_MERGE';
      files: File[];
      options: HdrMergeOptions;
      opencvUrl?: string;
    };

export type WorkerResponse =
  | { id: string; type: 'PROGRESS'; progress: ProgressEvent }
  | { id: string; type: 'RESULT'; result: StackResult }
  | { id: string; type: 'ERROR'; message: string; code?: string };

function post(msg: WorkerResponse, transfer: Transferable[] = []): void {
  self.postMessage(msg, { transfer });
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;
  try {
    await getOpenCV(req.opencvUrl);
    if (req.type === 'PRELOAD') {
      return;
    }

    if (req.type === 'FOCUS_STACK') {
      const result = await runFocusStack(
        req.files.length,
        (index, maxDim) => decodeFrame(req.files[index], { maxDim }),
        req.options,
        (progress) => post({ id: req.id, type: 'PROGRESS', progress })
      );
      const transfers: Transferable[] = [result.rgba.buffer, result.referenceRgba.buffer];
      if (result.floatRgb) transfers.push(result.floatRgb.buffer);
      if (result.focusMapRgba) transfers.push(result.focusMapRgba.buffer);
      post({ id: req.id, type: 'RESULT', result }, transfers);
      return;
    }

    if (req.type === 'HDR_MERGE') {
      const result = await runHdrMerge(
        req.files.length,
        (index, maxDim) =>
          decodeFrame(req.files[index], {
            maxDim,
            wantLinearFloat: req.options.mode === 'extended',
          }),
        req.options,
        (progress) => post({ id: req.id, type: 'PROGRESS', progress })
      );
      const transfers: Transferable[] = [result.rgba.buffer, result.referenceRgba.buffer];
      if (result.floatRgb) transfers.push(result.floatRgb.buffer);
      post({ id: req.id, type: 'RESULT', result }, transfers);
    }
  } catch (err) {
    const message = formatOpenCvError(err);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const code = (err as any)?.code as string | undefined;
    post({ id: req.id, type: 'ERROR', message, code });
  }
};
