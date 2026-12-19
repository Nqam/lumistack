import { useEffect, useRef, useState } from 'react';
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
  buildOutputBaseName,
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
  sourceFileNames: string[];
  defaultExportFormat?: ExportFormat;
  defaultJpegQuality?: number;
  onReprocess: () => void;
  onBackToSources: () => void;
}

function makeOffscreenBitmapCanvas(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d');
  if (ctx) {
    const view = new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength);
    ctx.putImageData(new ImageData(view as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
  }
  return c;
}

export function ResultView({
  mode,
  result,
  sourceFileNames,
  defaultExportFormat = 'jpeg',
  defaultJpegQuality = 96,
  onReprocess,
  onBackToSources,
}: ResultViewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const cachedCanvases = useRef<{
    res: HTMLCanvasElement;
    orig: HTMLCanvasElement;
    fmap: HTMLCanvasElement | null;
  } | null>(null);

  const [viewTab, setViewTab] = useState<ViewTab>('result');
  const [splitPos, setSplitPos] = useState(50);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [exportFormat, setExportFormat] = useState<ExportFormat>(defaultExportFormat);
  const [jpegQuality, setJpegQuality] = useState(defaultJpegQuality);
  const [exporting, setExporting] = useState(false);
  const [lastExport, setLastExport] = useState<ExportOutput | null>(null);
  const [saveFeedback, setSaveFeedback] = useState<string | null>(null);

  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const draggingSplit = useRef(false);
  const lastPanPt = useRef<{ x: number; y: number } | null>(null);
  const lastPinchDist = useRef<number | null>(null);

  const megapixels = ((result.width * result.height) / 1e6).toFixed(1);
  const hasShare = canUseWebShareFiles();
  const baseName = buildOutputBaseName(sourceFileNames, mode);
  const previewExt =
    exportFormat === 'tiff16' ? '_16bit.tiff' : exportFormat === 'png' ? '.png' : '.jpg';

  // Build cached offscreen canvases ONCE per result and clean up on unmount/change
  useEffect(() => {
    const res = makeOffscreenBitmapCanvas(result.rgba, result.width, result.height);
    const orig = makeOffscreenBitmapCanvas(result.referenceRgba, result.width, result.height);
    const fmap = result.focusMapRgba
      ? makeOffscreenBitmapCanvas(result.focusMapRgba, result.width, result.height)
      : null;

    cachedCanvases.current = { res, orig, fmap };

    return () => {
      res.width = 0;
      res.height = 0;
      orig.width = 0;
      orig.height = 0;
      if (fmap) {
        fmap.width = 0;
        fmap.height = 0;
      }
      cachedCanvases.current = null;
    };
  }, [result]);

  // Fast 60fps drawImage redraw without allocating canvases or putImageData on slider drag
  useEffect(() => {
    const canvas = canvasRef.current;
    const sources = cachedCanvases.current;
    if (!canvas || !sources) return;
    if (canvas.width !== result.width || canvas.height !== result.height) {
      canvas.width = result.width;
      canvas.height = result.height;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    if (viewTab === 'result') {
      ctx.drawImage(sources.res, 0, 0);
    } else if (viewTab === 'original') {
      ctx.drawImage(sources.orig, 0, 0);
    } else if (viewTab === 'focusmap' && sources.fmap) {
      ctx.drawImage(sources.fmap, 0, 0);
    } else if (viewTab === 'split') {
      ctx.drawImage(sources.orig, 0, 0);
      const cutX = Math.round((splitPos / 100) * result.width);
      if (cutX < result.width) {
        ctx.drawImage(
          sources.res,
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
  }, [result, viewTab, splitPos]);

  useEffect(() => {
    setLastExport(null);
    setSaveFeedback(null);
  }, [exportFormat, jpegQuality, result]);

  const buildExport = async (): Promise<ExportOutput> => {
    if (lastExport) return lastExport;
    setExporting(true);
    try {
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
    try {
      const out = await buildExport();
      const res = await shareToMobileGallery(out);
      setSaveFeedback(
        res === 'shared'
          ? 'Открыто системное меню «Поделиться» для сохранения в галерею.'
          : 'Браузер не поддерживает прямое меню «Поделиться» — файл скачан в загрузки.'
      );
    } catch (err) {
      setSaveFeedback(err instanceof Error ? err.message : 'Ошибка при экспорте файла.');
    }
  };

  const handleDownloadFiles = async () => {
    try {
      const out = await buildExport();
      downloadBlobToFiles(out);
      setSaveFeedback(
        `Файл ${out.fileName} (${(out.blob.size / (1024 * 1024)).toFixed(2)} МБ) сохранён в загрузки устройства / галерею.`
      );
    } catch (err) {
      setSaveFeedback(err instanceof Error ? err.message : 'Ошибка при экспорте файла.');
    }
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
      if (Math.abs(relX - splitPos) < 14) {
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
                  style={{ minHeight: 32, padding: '4px 10px' }}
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
                <ZoomOut size={15} />
              </button>
              <span className="mono small" style={{ minWidth: 42, textAlign: 'center' }}>
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                className="mini-btn"
                onClick={() => setZoom((z) => Math.min(8, Number((z * 1.4).toFixed(2))))}
                aria-label="Увеличить"
              >
                <ZoomIn size={15} />
              </button>
              <button
                type="button"
                className="mini-btn"
                onClick={resetView}
                aria-label="По экрану"
              >
                <Maximize2 size={14} />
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
              <>
                <div className="split-divider" style={{ left: `${splitPos}%` }}>
                  <div className="split-handle">⇄</div>
                </div>
                <span className="preview-badge left">До</span>
                <span className="preview-badge right">После</span>
              </>
            )}
          </div>

          {viewTab === 'split' && (
            <div className="field">
              <div className="field-label muted">
                <span>Слева: До (опорный кадр)</span>
                <span>Справа: После (результат)</span>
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

          <div className="card-meta-row">
            <span className="sim-pill">
              {result.width} × {result.height} ({megapixels} МП)
            </span>
            <span className="chip">Время: {(result.elapsedMs / 1000).toFixed(1)} с</span>
            <span className="chip">Обрезка: {result.cropInfo.croppedPercent}%</span>
            {result.tiled && <span className="sim-pill">Тайловая сборка</span>}
          </div>

          {result.evValues && (
            <div className="muted small mono">
              EV: {result.evValues.map((ev) => `${ev >= 0 ? '+' : ''}${ev}`).join(' · ')}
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
                <span className="mono">{jpegQuality}%</span>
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

          <div className="muted small mono" style={{ wordBreak: 'break-all' }}>
            Файл: {baseName}{previewExt}
          </div>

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

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <button
              type="button"
              className="btn btn-primary btn-block"
              onClick={handleDownloadFiles}
              disabled={exporting}
            >
              <Download size={17} />
              {exporting
                ? 'Подготовка файла…'
                : `Сохранить фото (${exportFormat === 'tiff16' ? 'TIFF 16-bit' : exportFormat.toUpperCase()})`}
            </button>

            {hasShare && (
              <button
                type="button"
                className="btn btn-block"
                onClick={handleSaveGallery}
                disabled={exporting}
              >
                <Share2 size={17} /> Поделиться / В Фото (iOS)
              </button>
            )}

            <div className="segmented" style={{ marginTop: 4 }}>
              <button type="button" className="btn btn-sm" onClick={onReprocess}>
                <RefreshCw size={15} /> Заново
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
