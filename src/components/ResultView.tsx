import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Download,
  RefreshCw,
  Share2,
  ZoomIn,
  ZoomOut,
  Maximize2,
} from 'lucide-react';
import {
  canUseWebShareFiles,
  downloadBlobToFiles,
  exportResultBlob,
  shareToMobileGallery,
  type ExportFormat,
  type ExportOutput,
} from '../engine/exporter';
import type { StackResult } from '../engine/types';

type ViewTab = 'result' | 'split' | 'original' | 'focusmap';

interface ResultViewProps {
  mode: 'focus' | 'hdr';
  result: StackResult;
  onReprocess: () => void;
  onBackToSources: () => void;
}

export function ResultView({ mode, result, onReprocess, onBackToSources }: ResultViewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);

  const [viewTab, setViewTab] = useState<ViewTab>('result');
  const [splitPos, setSplitPos] = useState(50);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [exportFormat, setExportFormat] = useState<ExportFormat>('jpeg');
  const [jpegQuality, setJpegQuality] = useState(96);
  const [exporting, setExporting] = useState(false);
  const [lastExport, setLastExport] = useState<ExportOutput | null>(null);
  const [saveFeedback, setSaveFeedback] = useState<string | null>(null);

  // Pointer pan + pinch-zoom tracking
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const draggingSplit = useRef(false);
  const lastPanPt = useRef<{ x: number; y: number } | null>(null);
  const lastPinchDist = useRef<number | null>(null);

  const megapixels = ((result.width * result.height) / 1e6).toFixed(1);
  const hasShare = canUseWebShareFiles();

  // Offscreen cached ImageData sources for fast redraw
  const imageSources = useMemo(() => {
    const mk = (rgba: Uint8ClampedArray) => {
      const c = new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength);
      return new ImageData(c as Uint8ClampedArray<ArrayBuffer>, result.width, result.height);
    };
    return {
      res: mk(result.rgba),
      orig: mk(result.referenceRgba),
      fmap: result.focusMapRgba ? mk(result.focusMapRgba) : null,
    };
  }, [result]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.width = result.width;
    canvas.height = result.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    if (viewTab === 'result') {
      ctx.putImageData(imageSources.res, 0, 0);
    } else if (viewTab === 'original') {
      ctx.putImageData(imageSources.orig, 0, 0);
    } else if (viewTab === 'focusmap' && imageSources.fmap) {
      ctx.putImageData(imageSources.fmap, 0, 0);
    } else if (viewTab === 'split') {
      // Draw original on left, result on right
      const tmpRes = document.createElement('canvas');
      tmpRes.width = result.width;
      tmpRes.height = result.height;
      tmpRes.getContext('2d')!.putImageData(imageSources.res, 0, 0);

      ctx.putImageData(imageSources.orig, 0, 0);
      const cutX = Math.round((splitPos / 100) * result.width);
      if (cutX < result.width) {
        ctx.drawImage(
          tmpRes,
          cutX,
          0,
          result.width - cutX,
          result.height,
          cutX,
          0,
          result.width - cutX,
          result.height
        );
      }
    }
  }, [imageSources, result.width, result.height, viewTab, splitPos]);

  // Clear stale cached export when format or quality changes
  useEffect(() => {
    setLastExport(null);
    setSaveFeedback(null);
  }, [exportFormat, jpegQuality, result]);

  const buildExport = async (): Promise<ExportOutput> => {
    if (lastExport) return lastExport;
    setExporting(true);
    try {
      const baseName = mode === 'focus' ? 'lumistack_focus' : 'lumistack_hdr';
      const out = await exportResultBlob({
        width: result.width,
        height: result.height,
        rgba: result.rgba,
        floatRgb: result.floatRgb,
        format: exportFormat,
        jpegQuality,
        baseName,
        sourceJpegDataUrl: result.sourceJpegDataUrl,
        exif: result.exif,
      });
      setLastExport(out);
      return out;
    } finally {
      setExporting(false);
    }
  };

  const handleSaveGallery = async () => {
    const out = await buildExport();
    const res = await shareToMobileGallery(out);
    setSaveFeedback(
      res === 'shared'
        ? 'Открыто системное меню «Поделиться» для сохранения в галерею.'
        : 'Браузер не поддерживает прямое меню «Поделиться» — файл скачан в загрузки.'
    );
  };

  const handleDownloadFiles = async () => {
    const out = await buildExport();
    downloadBlobToFiles(out);
    setSaveFeedback(`Файл ${out.fileName} (${(out.blob.size / (1024 * 1024)).toFixed(2)} МБ) сохранён.`);
  };

  const resetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (viewTab === 'split' && pointers.current.size === 1 && stageRef.current && zoom <= 1.05) {
      const rect = stageRef.current.getBoundingClientRect();
      const relX = ((e.clientX - rect.left) / rect.width) * 100;
      if (Math.abs(relX - splitPos) < 12) {
        draggingSplit.current = true;
        return;
      }
    }
    draggingSplit.current = false;
    if (pointers.current.size === 1) {
      lastPanPt.current = { x: e.clientX, y: e.clientY };
    } else if (pointers.current.size === 2) {
      const pts = Array.from(pointers.current.values());
      lastPinchDist.current = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (draggingSplit.current && stageRef.current) {
      const rect = stageRef.current.getBoundingClientRect();
      const pct = Math.max(2, Math.min(98, ((e.clientX - rect.left) / rect.width) * 100));
      setSplitPos(pct);
      return;
    }

    if (pointers.current.size === 2 && lastPinchDist.current) {
      const pts = Array.from(pointers.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const factor = dist / lastPinchDist.current;
      lastPinchDist.current = dist;
      setZoom((z) => Math.max(1, Math.min(8, z * factor)));
      return;
    }

    if (pointers.current.size === 1 && lastPanPt.current && zoom > 1) {
      const dx = e.clientX - lastPanPt.current.x;
      const dy = e.clientY - lastPanPt.current.y;
      lastPanPt.current = { x: e.clientX, y: e.clientY };
      setPan((p) => ({ x: p.x + dx, y: p.y + dy }));
    }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    pointers.current.delete(e.pointerId);
    draggingSplit.current = false;
    lastPinchDist.current = null;
    if (pointers.current.size === 1) {
      const rem = Array.from(pointers.current.values())[0];
      lastPanPt.current = { x: rem.x, y: rem.y };
    } else {
      lastPanPt.current = null;
    }
  };

  return (
    <div className="main-content">
      <div className="result-layout">
        {/* Viewer Panel */}
        <div className="panel" style={{ padding: 12 }}>
          <div className="viewer-toolbar">
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {(
                [
                  ['result', 'Результат'],
                  ['split', 'До / После'],
                  ['original', 'Оригинал'],
                  ...(result.focusMapRgba ? [['focusmap', 'Карта резкости']] : []),
                ] as Array<[ViewTab, string]>
              ).map(([tab, label]) => (
                <button
                  key={tab}
                  type="button"
                  className={`seg-btn ${viewTab === tab ? 'active' : ''}`}
                  style={{ minHeight: 34, padding: '4px 10px' }}
                  onClick={() => setViewTab(tab)}
                >
                  {label}
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <button
                type="button"
                className="mini-btn"
                onClick={() => setZoom((z) => Math.max(1, Number((z / 1.4).toFixed(2))))}
                aria-label="Уменьшить"
              >
                <ZoomOut size={16} />
              </button>
              <span style={{ fontSize: '0.8rem', minWidth: 44, textAlign: 'center' }}>
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                className="mini-btn"
                onClick={() => setZoom((z) => Math.min(8, Number((z * 1.4).toFixed(2))))}
                aria-label="Увеличить"
              >
                <ZoomIn size={16} />
              </button>
              <button
                type="button"
                className="mini-btn"
                onClick={resetView}
                aria-label="По экрану"
              >
                <Maximize2 size={15} />
              </button>
            </div>
          </div>

          <div
            ref={stageRef}
            className="viewer-stage"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onWheel={(e) => {
              e.preventDefault();
              const factor = e.deltaY < 0 ? 1.15 : 0.87;
              setZoom((z) => {
                const nz = Math.max(1, Math.min(8, z * factor));
                if (nz === 1) setPan({ x: 0, y: 0 });
                return nz;
              });
            }}
          >
            <div
              className="viewer-canvas-wrap"
              style={{
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                cursor: zoom > 1 ? 'grab' : viewTab === 'split' ? 'ew-resize' : 'default',
              }}
            >
              <canvas ref={canvasRef} />
            </div>

            {viewTab === 'split' && (
              <div className="split-handle" style={{ left: `${splitPos}%` }}>
                <div className="split-knob">⇄</div>
              </div>
            )}
          </div>

          {viewTab === 'split' && (
            <div className="field">
              <div className="field-label">
                <span>Слева: Оригинал (опорный кадр)</span>
                <span>Справа: Результат</span>
              </div>
              <input
                type="range"
                min={2}
                max={98}
                value={Math.round(splitPos)}
                onChange={(e) => setSplitPos(Number(e.target.value))}
              />
            </div>
          )}
        </div>

        {/* Info & Export Panel */}
        <div className="panel">
          <h3 className="panel-title">Итог и экспорт без потери качества</h3>

          <div className="feature-meta">
            <span className="pill pill-accent">
              {result.width} × {result.height} ({megapixels} МП)
            </span>
            <span className="pill">Время: {(result.elapsedMs / 1000).toFixed(1)} с</span>
            <span className="pill">Обрезка границ: {result.cropInfo.croppedPercent}%</span>
            {result.tiled && <span className="pill pill-accent">Тайловая обработка</span>}
          </div>

          {result.evValues && (
            <div style={{ fontSize: '0.8rem', color: '#94a3b8' }}>
              Экспозиции (от тёмного к светлому):{' '}
              {result.evValues.map((ev) => `${ev >= 0 ? '+' : ''}${ev} EV`).join(' · ')}
            </div>
          )}

          <div className="field">
            <div className="field-label">Формат сохранения</div>
            <div className="segmented three">
              {(
                [
                  ['jpeg', 'JPEG'],
                  ['png', 'PNG'],
                  ['tiff16', '16-bit TIFF'],
                ] as Array<[ExportFormat, string]>
              ).map(([fmt, label]) => (
                <button
                  key={fmt}
                  type="button"
                  className={`seg-btn ${exportFormat === fmt ? 'active' : ''}`}
                  onClick={() => setExportFormat(fmt)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {exportFormat === 'jpeg' && (
            <div className="field">
              <div className="field-label">
                <span>Качество JPEG</span>
                <span>{jpegQuality}%</span>
              </div>
              <input
                type="range"
                min={90}
                max={100}
                value={jpegQuality}
                onChange={(e) => setJpegQuality(Number(e.target.value))}
              />
            </div>
          )}

          {lastExport && (
            <div className="alert alert-info">
              <div>
                <strong>
                  {lastExport.fileName} · {(lastExport.blob.size / (1024 * 1024)).toFixed(2)} МБ
                </strong>
                <div style={{ marginTop: 4 }}>{lastExport.exifNotice}</div>
              </div>
            </div>
          )}

          {saveFeedback && (
            <div className="alert alert-info">
              <div>{saveFeedback}</div>
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <button
              type="button"
              className="btn btn-primary btn-block"
              onClick={handleSaveGallery}
              disabled={exporting}
            >
              <Share2 size={18} />
              {exporting
                ? 'Подготовка файла…'
                : hasShare
                  ? 'Сохранить в галерею'
                  : 'Сохранить (Поделиться / Скачать)'}
            </button>

            <button
              type="button"
              className="btn btn-block"
              onClick={handleDownloadFiles}
              disabled={exporting}
            >
              <Download size={18} /> Скачать в файлы ({exportFormat === 'tiff16' ? 'TIFF 16-bit' : exportFormat.toUpperCase()})
            </button>

            <div className="segmented" style={{ marginTop: 4 }}>
              <button type="button" className="btn btn-sm" onClick={onReprocess}>
                <RefreshCw size={15} /> Обработать заново
              </button>
              <button type="button" className="btn btn-sm" onClick={onBackToSources}>
                <ArrowLeft size={15} /> К исходникам
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
