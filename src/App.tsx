import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Info, Layers, Monitor, Smartphone } from 'lucide-react';
import { CompatModal } from './components/CompatModal';
import { HomeView } from './components/HomeView';
import { ResultView } from './components/ResultView';
import { WorkspaceView, type LoadedFrameItem } from './components/WorkspaceView';
import { createThumbnailBlob } from './engine/decoder';
import type {
  AppMode,
  FocusStackOptions,
  HdrMergeOptions,
  ProgressEvent,
  StackResult,
} from './engine/types';
import { cacheSessionFiles, clearSessionCache } from './utils/storage';
import { ProcessingClient } from './workers/workerClient';

type LayoutMode = 'mobile' | 'desktop';

function detectInitialLayout(): LayoutMode {
  if (typeof window === 'undefined') return 'mobile';
  const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  return window.innerWidth < 880 || coarse ? 'mobile' : 'desktop';
}

function compareByFileName(a: LoadedFrameItem, b: LoadedFrameItem): number {
  return a.file.name.localeCompare(b.file.name, undefined, {
    numeric: true,
    sensitivity: 'base',
  });
}

export function App() {
  const [mode, setMode] = useState<AppMode>('home');
  const [layout, setLayout] = useState<LayoutMode>(detectInitialLayout);
  const [showCompat, setShowCompat] = useState(false);
  const [autoSortByName, setAutoSortByName] = useState(true);

  const [focusFrames, setFocusFrames] = useState<LoadedFrameItem[]>([]);
  const [hdrFrames, setHdrFrames] = useState<LoadedFrameItem[]>([]);
  const [loadingThumbs, setLoadingThumbs] = useState(false);

  const [focusOptions, setFocusOptions] = useState<FocusStackOptions>({
    algorithm: 'pyramid',
    alignment: 'affine',
    quality: 'full',
  });

  const [hdrOptions, setHdrOptions] = useState<HdrMergeOptions>({
    mode: 'natural',
    autoSortByEv: true,
    align: true,
    ghostRemoval: true,
    toneStrength: 0.65,
    saturation: 1.1,
    quality: 'full',
  });

  const [processing, setProcessing] = useState(false);
  const [progress, setProgress] = useState<ProgressEvent | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<StackResult | null>(null);

  const workerRef = useRef<ProcessingClient | null>(null);
  if (!workerRef.current) {
    workerRef.current = new ProcessingClient();
  }

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      workerRef.current?.cancel();
    };
  }, []);

  const currentFrames = mode === 'hdr' ? hdrFrames : focusFrames;
  const setCurrentFrames = mode === 'hdr' ? setHdrFrames : setFocusFrames;

  const handleAddFiles = async (fileList: FileList | File[]) => {
    if (mode === 'home') return;
    const files = Array.from(fileList);
    if (files.length === 0) return;

    setErrorMsg(null);
    setLoadingThumbs(true);

    const placeholders: LoadedFrameItem[] = files.map((file) => ({
      id: crypto.randomUUID(),
      file,
      format: file.name.split('.').pop()?.toUpperCase() || 'IMG',
      exif: {},
    }));

    setCurrentFrames((prev) => {
      const combined = [...prev, ...placeholders];
      const next = autoSortByName ? combined.sort(compareByFileName) : combined;
      cacheSessionFiles(mode, next.map((x) => x.file));
      return next;
    });

    for (const item of placeholders) {
      try {
        const info = await createThumbnailBlob(item.file, 320);
        setCurrentFrames((prev) =>
          prev.map((f) =>
            f.id === item.id
              ? {
                  ...f,
                  thumbnailUrl: info.thumbnailUrl,
                  width: info.width,
                  height: info.height,
                  exif: info.exif,
                  format: info.format,
                }
              : f
          )
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setCurrentFrames((prev) =>
          prev.map((f) => (f.id === item.id ? { ...f, error: msg } : f))
        );
      }
    }

    setLoadingThumbs(false);
  };

  const handleRemoveFrame = (id: string) => {
    setCurrentFrames((prev) => {
      const target = prev.find((f) => f.id === id);
      if (target?.thumbnailUrl) URL.revokeObjectURL(target.thumbnailUrl);
      return prev.filter((f) => f.id !== id);
    });
  };

  const handleMoveFrame = (index: number, delta: -1 | 1) => {
    setCurrentFrames((prev) => {
      const next = [...prev];
      const target = index + delta;
      if (target < 0 || target >= next.length) return prev;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  };

  const handleClearAll = () => {
    currentFrames.forEach((f) => {
      if (f.thumbnailUrl) URL.revokeObjectURL(f.thumbnailUrl);
    });
    setCurrentFrames([]);
    setErrorMsg(null);
    if (mode !== 'home') clearSessionCache(mode);
  };

  const handleSortByName = () => {
    setCurrentFrames((prev) => {
      const next = [...prev].sort(compareByFileName);
      if (mode !== 'home') cacheSessionFiles(mode, next.map((x) => x.file));
      return next;
    });
  };

  const handleToggleAutoSortByName = (enabled: boolean) => {
    setAutoSortByName(enabled);
    if (enabled && mode !== 'home') {
      setCurrentFrames((prev) => {
        const next = [...prev].sort(compareByFileName);
        cacheSessionFiles(mode, next.map((x) => x.file));
        return next;
      });
    }
  };

  const handleRun = async () => {
    if (mode === 'home') return;
    const validFiles = currentFrames.filter((f) => !f.error).map((f) => f.file);
    if (validFiles.length < 2) {
      setErrorMsg('Необходимо минимум 2 корректных изображения для объединения.');
      return;
    }

    setErrorMsg(null);
    setProcessing(true);
    setProgress({ stage: 'Подготовка кадров…', percent: 2 });

    try {
      const client = workerRef.current!;
      const res =
        mode === 'focus'
          ? await client.runFocusStack(validFiles, focusOptions, setProgress)
          : await client.runHdrMerge(validFiles, hdrOptions, setProgress);
      setResult(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg !== 'CANCELLED') {
        setErrorMsg(msg);
      }
    } finally {
      setProcessing(false);
      setProgress(null);
    }
  };

  const handleCancel = () => {
    workerRef.current?.cancel();
    setProcessing(false);
    setProgress(null);
  };

  return (
    <div className={`app-shell layout-${layout}`}>
      <header className="topbar">
        <div className="brand-group">
          {mode !== 'home' ? (
            <button
              type="button"
              className="icon-btn"
              onClick={() => {
                if (result) {
                  setResult(null);
                } else if (!processing) {
                  setMode('home');
                  setErrorMsg(null);
                }
              }}
              aria-label="Назад"
            >
              <ArrowLeft size={18} />
            </button>
          ) : (
            <div className="brand-logo">
              <Layers size={19} color="#38bdf8" />
            </div>
          )}
          <div>
            <h1 className="brand-title">LumiStack</h1>
            <span className="brand-sub">
              {mode === 'home'
                ? 'Focus & HDR Studio'
                : mode === 'focus'
                  ? 'Focus Stacking'
                  : 'Exposure Bracketing / HDR'}
            </span>
          </div>
        </div>

        <div className="topbar-actions">
          <div className="mode-switch" role="group" aria-label="Режим интерфейса">
            <button
              type="button"
              className={layout === 'mobile' ? 'active' : ''}
              onClick={() => setLayout('mobile')}
            >
              <Smartphone size={14} /> Mobile
            </button>
            <button
              type="button"
              className={layout === 'desktop' ? 'active' : ''}
              onClick={() => setLayout('desktop')}
            >
              <Monitor size={14} /> Desktop
            </button>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setShowCompat(true)}
            aria-label="Совместимость устройства"
          >
            <Info size={18} />
          </button>
        </div>
      </header>

      {mode === 'home' && <HomeView onSelectMode={(m) => { setMode(m); setResult(null); setErrorMsg(null); }} />}

      {mode !== 'home' && result && (
        <ResultView
          mode={mode}
          result={result}
          onReprocess={() => {
            setResult(null);
            setTimeout(() => handleRun(), 0);
          }}
          onBackToSources={() => setResult(null)}
        />
      )}

      {mode !== 'home' && !result && (
        <WorkspaceView
          mode={mode}
          frames={currentFrames}
          loadingThumbs={loadingThumbs}
          processing={processing}
          progress={progress}
          errorMsg={errorMsg}
          focusOptions={focusOptions}
          hdrOptions={hdrOptions}
          onAddFiles={handleAddFiles}
          onRemoveFrame={handleRemoveFrame}
          onMoveFrame={handleMoveFrame}
          onClearAll={handleClearAll}
          autoSortByName={autoSortByName}
          onToggleAutoSortByName={handleToggleAutoSortByName}
          onSortByName={handleSortByName}
          onChangeFocusOptions={setFocusOptions}
          onChangeHdrOptions={setHdrOptions}
          onRun={handleRun}
          onCancel={handleCancel}
        />
      )}

      {showCompat && <CompatModal onClose={() => setShowCompat(false)} />}
    </div>
  );
}

export default App;
