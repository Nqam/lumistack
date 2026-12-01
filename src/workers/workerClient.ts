import type {
  FocusStackOptions,
  HdrMergeOptions,
  ProgressEvent,
  StackResult,
} from '../engine/types';
import type { WorkerRequest, WorkerResponse } from './processing.worker';

export class ProcessingClient {
  private worker: Worker | null = null;
  private activeReject: ((reason?: unknown) => void) | null = null;

  private ensureWorker(): Worker {
    if (!this.worker) {
      this.worker = new Worker(new URL('./processing.worker.ts', import.meta.url), {
        type: 'module',
        name: 'lumistack-processor',
      });
    }
    return this.worker;
  }

  private runJob(
    req: WorkerRequest,
    onProgress: (ev: ProgressEvent) => void
  ): Promise<StackResult> {
    return new Promise<StackResult>((resolve, reject) => {
      const worker = this.ensureWorker();
      this.activeReject = reject;

      const cleanup = () => {
        worker.removeEventListener('message', onMsg);
        worker.removeEventListener('error', onErr);
        this.activeReject = null;
      };

      const onMsg = (e: MessageEvent<WorkerResponse>) => {
        const msg = e.data;
        if (msg.id !== req.id) return;
        if (msg.type === 'PROGRESS') {
          onProgress(msg.progress);
        } else if (msg.type === 'RESULT') {
          cleanup();
          resolve(msg.result);
        } else if (msg.type === 'ERROR') {
          cleanup();
          const err = new Error(msg.message);
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (err as any).code = msg.code;
          reject(err);
        }
      };

      const onErr = (e: ErrorEvent) => {
        cleanup();
        if (this.worker) {
          this.worker.terminate();
          this.worker = null;
        }
        const detail = e.message?.trim();
        const fallback =
          'Сбой фонового обработчика (возможна нехватка памяти на полном разрешении или устаревший кэш после обновления сайта). Попробуйте обновить страницу или выбрать режим «Предпросмотр (1600px)».';
        reject(new Error(detail ? `Ошибка Web Worker: ${detail}` : fallback));
      };

      worker.addEventListener('message', onMsg);
      worker.addEventListener('error', onErr);
      worker.postMessage(req);
    });
  }

  private getOpenCvUrl(): string {
    const base = import.meta.env.BASE_URL || './';
    return new URL(`${base}vendor/opencv.js`, window.location.href).href;
  }

  /**
   * Pre-warms OpenCV WASM in the background worker so processing starts immediately.
   */
  preload(): void {
    const worker = this.ensureWorker();
    worker.postMessage({
      id: 'preload',
      type: 'PRELOAD',
      opencvUrl: this.getOpenCvUrl(),
    } satisfies WorkerRequest);
  }

  runFocusStack(
    files: File[],
    options: FocusStackOptions,
    onProgress: (ev: ProgressEvent) => void
  ): Promise<StackResult> {
    return this.runJob(
      {
        id: crypto.randomUUID(),
        type: 'FOCUS_STACK',
        files,
        options,
        opencvUrl: this.getOpenCvUrl(),
      },
      onProgress
    );
  }

  runHdrMerge(
    files: File[],
    options: HdrMergeOptions,
    onProgress: (ev: ProgressEvent) => void
  ): Promise<StackResult> {
    return this.runJob(
      {
        id: crypto.randomUUID(),
        type: 'HDR_MERGE',
        files,
        options,
        opencvUrl: this.getOpenCvUrl(),
      },
      onProgress
    );
  }

  /**
   * Immediately terminates the background worker to abort heavy WASM operations and free memory.
   */
  cancel(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    if (this.activeReject) {
      const rej = this.activeReject;
      this.activeReject = null;
      rej(new Error('CANCELLED'));
    }
  }
}
