import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Home,
  Info,
  Layers,
  Monitor,
  Moon,
  Smartphone,
  Sun,
  SunMedium,
} from 'lucide-react';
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
import { clearSessionCache } from './utils/storage';
import { ProcessingClient } from './workers/workerClient';

type LayoutMode = 'mobile' | 'desktop';
type ThemeMode = 'dark' | 'light';

function detectInitialLayout(): LayoutMode {
  if (typeof window === 'undefined') return 'mobile';
  const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  return window.innerWidth < 880 || coarse ? 'mobile' : 'desktop';
}

function getInitialTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem('lumistack-theme');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // ignore storage errors
  }
  return 'dark';
}

function compareByFileName(a: LoadedFrameItem, b: LoadedFrameItem): number {
  return a.file.name.localeCompare(b.file.name, undefined, {
    numeric: true,
    sensitivity: 'base',
  });
}

function getInitialMode(): AppMode {
  if (typeof window === 'undefined') return 'home';
  const h = window.location.hash.replace(/^#/, '');
  if (h === 'focus' || h === 'hdr') return h;
  return 'home';
}

export function App() {
  const [mode, setMode] = useState<AppMode>(getInitialMode);
  const [layout, setLayout] = useState<LayoutMode>(detectInitialLayout);
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);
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
    mode: 'extended',
    autoSortByEv: true,
    align: true,
    ghostRemoval: true,
    toneStrength: 0.45,
    saturation: 1.0,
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

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem('lumistack-theme', theme);
    } catch {
      // ignore
    }
  }, [theme]);

  useEffect(() => {
    clearSessionCache();
    const timer = window.setTimeout(() => {
      try {
        if (!workerRef.current) workerRef.current = new ProcessingClient();
        workerRef.current.preload();
      } catch {
        // ignore preload error; will retry on run
      }
    }, 600);
    return () => {
      window.clearTimeout(timer);
      workerRef.current?.cancel();
    };
  }, []);

  const currentFrames = mode === 'hdr' ? hdrFrames : focusFrames;
  const setCurrentFrames = mode === 'hdr' ? setHdrFrames : setFocusFrames;

  useEffect(() => {
    const onHashChange = () => {
      const h = window.location.hash.replace(/^#/, '');
      const next: AppMode = h === 'focus' || h === 'hdr' ? h : 'home';
      setMode((prev) => (prev === next ? prev : next));
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const switchMode = (nextMode: AppMode) => {
    if (processing) return;
    setMode(nextMode);
    setResult(null);
    setErrorMsg(null);
    if (typeof window !== 'undefined') {
      const targetHash = nextMode === 'home' ? '' : `#${nextMode}`;
      if (window.location.hash !== targetHash) {
        window.history.replaceState(null, '', targetHash || window.location.pathname + window.location.search);
      }
    }
  };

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
      return mode === 'focus' && autoSortByName ? combined.sort(compareByFileName) : combined;
    });

    for (const item of placeholders) {
      try {
        const info = await createThumbnailBlob(item.file, 320);
        let attached = false;
        setCurrentFrames((prev) =>
          prev.map((f) => {
            if (f.id !== item.id) return f;
            attached = true;
            return {
              ...f,
              thumbnailUrl: info.thumbnailUrl,
              width: info.width,
              height: info.height,
              exif: info.exif,
              format: info.format,
            };
          })
        );
        // Prevent ObjectURL leak if user cleared or removed the item while thumbnail was decoding
        setTimeout(() => {
          if (!attached) URL.revokeObjectURL(info.thumbnailUrl);
        }, 0);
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
    setCurrentFrames((prev) => [...prev].sort(compareByFileName));
  };

  const handleToggleAutoSortByName = (enabled: boolean) => {
    setAutoSortByName(enabled);
    if (enabled && mode === 'focus') {
      setCurrentFrames((prev) => [...prev].sort(compareByFileName));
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
    <div className="app-shell" data-view={layout} data-theme={theme}>
      <header className="topbar">
        <div className="brand">
          {mode !== 'home' ? (
            <button
              type="button"
              className="icon-btn"
              onClick={() => {
                if (result) setResult(null);
                else if (!processing) switchMode('home');
              }}
              aria-label="Назад"
            >
              <ArrowLeft size={17} />
            </button>
          ) : (
            <div className="brand-icon">
              <Layers size={22} />
            </div>
          )}
          <div>
            <h1 className="brand-title">LumiStack</h1>
            <span className="brand-sub">
              {mode === 'home'
                ? 'Focus & HDR Studio'
                : mode === 'focus'
                  ? 'Focus Stacking'
                  : 'HDR / Bracketing'}
            </span>
          </div>
        </div>

        <nav className="desktop-nav" aria-label="Навигация">
          <button
            type="button"
            className={`nav-btn ${mode === 'home' ? 'active' : ''}`}
            onClick={() => switchMode('home')}
            disabled={processing}
          >
            <Home size={16} /> <span>Главная</span>
          </button>
          <button
            type="button"
            className={`nav-btn ${mode === 'focus' ? 'active' : ''}`}
            onClick={() => switchMode('focus')}
            disabled={processing}
          >
            <Layers size={16} /> <span>Focus Stacking</span>
          </button>
          <button
            type="button"
            className={`nav-btn ${mode === 'hdr' ? 'active' : ''}`}
            onClick={() => switchMode('hdr')}
            disabled={processing}
          >
            <SunMedium size={16} /> <span>HDR / Exposure</span>
          </button>
        </nav>

        <div className="topbar-actions">
          <div className="view-switch" role="group" aria-label="Режим интерфейса">
            <button
              type="button"
              className={`view-switch-btn ${layout === 'mobile' ? 'active' : ''}`}
              onClick={() => setLayout('mobile')}
              title="Мобильный интерфейс"
            >
              <Smartphone size={13} /> <span>Мобильный</span>
            </button>
            <button
              type="button"
              className={`view-switch-btn ${layout === 'desktop' ? 'active' : ''}`}
              onClick={() => setLayout('desktop')}
              title="Десктопный интерфейс"
            >
              <Monitor size={13} /> <span>ПК</span>
            </button>
          </div>

          <button
            type="button"
            className="icon-btn"
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            aria-label="Переключить тему"
            title={theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'}
          >
            {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
          </button>

          <button
            type="button"
            className="icon-btn desktop-only"
            onClick={() => setShowCompat(true)}
            aria-label="Совместимость устройства"
            title="Совместимость устройства"
          >
            <Info size={16} />
          </button>
        </div>
      </header>

      {mode === 'home' && (
        <HomeView onSelectMode={(m) => switchMode(m)} />
      )}

      {mode !== 'home' && result && (
        <ResultView
          mode={mode}
          result={result}
          sourceFileNames={currentFrames.filter((f) => !f.error).map((f) => f.file.name)}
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

      <nav className="mobile-tabbar" aria-label="Мобильная навигация">
        <button
          type="button"
          className={`nav-btn ${mode === 'home' ? 'active' : ''}`}
          onClick={() => switchMode('home')}
          disabled={processing}
        >
          <Home size={18} /> <span>Главная</span>
        </button>
        <button
          type="button"
          className={`nav-btn ${mode === 'focus' ? 'active' : ''}`}
          onClick={() => switchMode('focus')}
          disabled={processing}
        >
          <Layers size={18} /> <span>Focus</span>
        </button>
        <button
          type="button"
          className={`nav-btn ${mode === 'hdr' ? 'active' : ''}`}
          onClick={() => switchMode('hdr')}
          disabled={processing}
        >
          <SunMedium size={18} /> <span>HDR</span>
        </button>
        <button
          type="button"
          className={`nav-btn ${showCompat ? 'active' : ''}`}
          onClick={() => setShowCompat(true)}
        >
          <Info size={18} /> <span>Инфо</span>
        </button>
      </nav>

      {showCompat && <CompatModal onClose={() => setShowCompat(false)} />}
    </div>
  );
}

export default App;
