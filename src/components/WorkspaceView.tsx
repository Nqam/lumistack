import { useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpAZ,
  FolderOpen,
  HelpCircle,
  ImagePlus,
  Play,
  Trash2,
  XCircle,
} from 'lucide-react';
import type {
  AlignmentModel,
  FocusAlgorithm,
  FocusStackOptions,
  FrameExif,
  HdrMergeOptions,
  ProgressEvent,
  QualityMode,
} from '../engine/types';

export interface LoadedFrameItem {
  id: string;
  file: File;
  thumbnailUrl?: string;
  width?: number;
  height?: number;
  format: string;
  exif: FrameExif;
  error?: string;
}

interface WorkspaceViewProps {
  mode: 'focus' | 'hdr';
  frames: LoadedFrameItem[];
  loadingThumbs: boolean;
  processing: boolean;
  progress: ProgressEvent | null;
  errorMsg: string | null;
  focusOptions: FocusStackOptions;
  hdrOptions: HdrMergeOptions;
  onAddFiles: (files: FileList | File[]) => void;
  onRemoveFrame: (id: string) => void;
  onMoveFrame: (index: number, delta: -1 | 1) => void;
  onClearAll: () => void;
  autoSortByName: boolean;
  onToggleAutoSortByName: (enabled: boolean) => void;
  onSortByName: () => void;
  onChangeFocusOptions: (next: FocusStackOptions) => void;
  onChangeHdrOptions: (next: HdrMergeOptions) => void;
  onRun: () => void;
  onCancel: () => void;
}

const ACCEPT_ATTR =
  'image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif,.dng,.arw,.raf,.cr2,.cr3,.nef,.nrw,.orf,.rw2,.pef,.srw';

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

function formatShutter(t?: number): string {
  if (!t) return '';
  if (t >= 1) return `${t.toFixed(1)}s`;
  return `1/${Math.round(1 / t)}s`;
}

export function WorkspaceView({
  mode,
  frames,
  loadingThumbs,
  processing,
  progress,
  errorMsg,
  focusOptions,
  hdrOptions,
  onAddFiles,
  onRemoveFrame,
  onMoveFrame,
  onClearAll,
  autoSortByName,
  onToggleAutoSortByName,
  onSortByName,
  onChangeFocusOptions,
  onChangeHdrOptions,
  onRun,
  onCancel,
}: WorkspaceViewProps) {
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const filesInputRef = useRef<HTMLInputElement | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [showModeGuide, setShowModeGuide] = useState(false);

  const totalBytes = frames.reduce((acc, f) => acc + f.file.size, 0);
  const validCount = frames.filter((f) => !f.error).length;

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    if (e.dataTransfer.files?.length) {
      onAddFiles(e.dataTransfer.files);
    }
  };

  return (
    <div className="main-content">
      <div className="workspace-grid">
        {/* Left: Upload & Frames */}
        <div className="panel">
          <div className="panel-header">
            <h2 className="panel-title">
              {mode === 'focus' ? 'Кадры Focus Bracketing' : 'Кадры Exposure Bracketing'}
            </h2>
            {frames.length > 0 && (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {mode === 'focus' && frames.length >= 2 && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={onSortByName}
                    disabled={processing}
                    title="Отсортировать кадры по имени с учётом чисел"
                  >
                    <ArrowUpAZ size={15} /> По имени
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-sm btn-danger"
                  onClick={onClearAll}
                  disabled={processing}
                >
                  <Trash2 size={15} /> Очистить
                </button>
              </div>
            )}
          </div>

          <input
            ref={galleryInputRef}
            type="file"
            multiple
            accept={ACCEPT_ATTR}
            style={{ display: 'none' }}
            onChange={(e) => {
              if (e.target.files?.length) onAddFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <input
            ref={filesInputRef}
            type="file"
            multiple
            accept="*/*"
            style={{ display: 'none' }}
            onChange={(e) => {
              if (e.target.files?.length) onAddFiles(e.target.files);
              e.target.value = '';
            }}
          />

          <div
            className={`dropzone ${dragOver ? 'dragover' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={handleDrop}
            onClick={() => galleryInputRef.current?.click()}
          >
            <ImagePlus size={28} color="var(--accent)" />
            <div>
              <div style={{ fontWeight: 700, fontSize: '14.5px' }}>
                Добавить серию фотографий
              </div>
              <div style={{ fontSize: '12.5px', color: 'var(--muted)', marginTop: 2 }}>
                Перетащите файлы сюда или выберите несколько кадров (JPEG, HEIC, DNG, ARW, RAF, CR2/3, NEF)
              </div>
            </div>
            <div className="dropzone-actions" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => galleryInputRef.current?.click()}
                disabled={processing}
              >
                <ImagePlus size={16} /> Из галереи / фото
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => filesInputRef.current?.click()}
                disabled={processing}
              >
                <FolderOpen size={16} /> Файловый менеджер (RAW)
              </button>
            </div>
          </div>

          <div className="stats-row">
            <span>
              Кадров: <strong>{frames.length}</strong>
              {loadingThumbs ? ' (чтение метаданных…)' : ''}
            </span>
            <span>
              Объём: <strong>{formatBytes(totalBytes)}</strong>
            </span>
          </div>

          {errorMsg && (
            <div className="alert alert-error">
              <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 2 }} />
              <div>{errorMsg}</div>
            </div>
          )}

          {frames.length > 0 && (
            <div className="thumb-list">
              {frames.map((item, idx) => (
                <div key={item.id} className="thumb-card">
                  <div className="thumb-img-wrap">
                    {item.thumbnailUrl ? (
                      <img src={item.thumbnailUrl} alt={item.file.name} />
                    ) : (
                      <div
                        style={{
                          width: '100%',
                          height: '100%',
                          display: 'grid',
                          placeItems: 'center',
                          fontSize: '11px',
                          color: item.error ? 'var(--danger)' : 'var(--muted)',
                          padding: 6,
                          textAlign: 'center',
                        }}
                      >
                        {item.error ? 'Ошибка' : item.format}
                      </div>
                    )}
                    <span className="thumb-badge">#{idx + 1}</span>
                    {mode === 'hdr' && typeof item.exif.computedEv === 'number' && (
                      <span className="thumb-ev">
                        {item.exif.exposureBias !== undefined
                          ? `${item.exif.exposureBias >= 0 ? '+' : ''}${item.exif.exposureBias.toFixed(1)} EV`
                          : `EV ${item.exif.computedEv.toFixed(1)}`}
                      </span>
                    )}
                  </div>

                  <div className="thumb-info">
                    <div className="thumb-name" title={item.file.name}>
                      {item.file.name}
                    </div>
                    <div className="thumb-sub">
                      {item.width && item.height ? `${item.width}×${item.height} · ` : ''}
                      {item.format} · {formatBytes(item.file.size)}
                    </div>
                    {item.exif.exposureTime && (
                      <div className="thumb-sub">
                        {formatShutter(item.exif.exposureTime)}
                        {item.exif.fNumber ? ` · f/${item.exif.fNumber}` : ''}
                        {item.exif.iso ? ` · ISO ${item.exif.iso}` : ''}
                      </div>
                    )}
                    {item.error && (
                      <div className="thumb-sub" style={{ color: 'var(--danger)' }}>
                        {item.error}
                      </div>
                    )}
                  </div>

                  <div className="thumb-controls">
                    <button
                      type="button"
                      className="mini-btn"
                      onClick={() => onMoveFrame(idx, -1)}
                      disabled={idx === 0 || processing}
                      aria-label="Переместить выше"
                    >
                      <ArrowUp size={15} />
                    </button>
                    <button
                      type="button"
                      className="mini-btn"
                      onClick={() => onMoveFrame(idx, 1)}
                      disabled={idx === frames.length - 1 || processing}
                      aria-label="Переместить ниже"
                    >
                      <ArrowDown size={15} />
                    </button>
                    <button
                      type="button"
                      className="mini-btn"
                      onClick={() => onRemoveFrame(item.id)}
                      disabled={processing}
                      aria-label="Удалить кадр"
                    >
                      <Trash2 size={15} color="var(--danger)" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Right: Processing Options & Action */}
        <div className="panel">
          <div className="panel-header">
            <h3 className="panel-title">Параметры обработки</h3>
            <button
              type="button"
              className={`btn btn-sm ${showModeGuide ? 'btn-primary' : ''}`}
              onClick={() => setShowModeGuide((prev) => !prev)}
            >
              <HelpCircle size={14} />
              {showModeGuide ? 'Скрыть пояснения' : 'О режимах'}
            </button>
          </div>

          {showModeGuide && (
            <div className="mode-guide-card">
              {mode === 'focus' ? (
                <>
                  <div className="mode-guide-item">
                    <strong>Пирамида (PMax) — быстрее (1 проход)</strong>
                    <p>
                      <b>Для чего:</b> макросъёмка насекомых, тонкие волоски, щетинки, усики и сложные текстуры без ореолов.
                    </p>
                    <p>
                      <b>Скорость и устройства:</b> в 1.5–2 раза быстрее карты резкости на любых устройствах (смартфоны и ПК). Оптимальный выбор для серий из 10–30 кадров.
                    </p>
                  </div>
                  <div className="mode-guide-item">
                    <strong>Карта резкости (DMap) — детальнее на гладком фоне (2 прохода)</strong>
                    <p>
                      <b>Для чего:</b> предметная съёмка и объекты на ровном размытом фоне (боке), где важно подавить шум между плоскостями фокуса.
                    </p>
                    <p>
                      <b>Скорость и устройства:</b> медленнее, так как строит карту глубины в 2 прохода. На флагманах (iPhone Pro, Galaxy S Ultra) и ПК быстро работает до 12–20 МП; для 24–50 МП серий от 15 кадров быстрее «Пирамида» или «Предпросмотр».
                    </p>
                  </div>
                  <div className="mode-guide-item">
                    <strong>Выравнивание и разрешение</strong>
                    <p>
                      <b>Авто (Affine):</b> для съёмки с рук, макрорельс и Focus Breathing. <b>Выкл:</b> быстрее всего при жёсткой фиксации на штативе.
                    </p>
                    <p>
                      <b>Предпросмотр (1600px):</b> ускоряет сборку в 4–10 раз на телефоне для быстрой проверки серии перед финалом в «Полном качестве».
                    </p>
                  </div>
                </>
              ) : (
                <>
                  <div className="mode-guide-item">
                    <strong>32-bit Linear HDR + Bilateral Tone Mapping</strong>
                    <p>
                      <b>Для чего:</b> интерьеры с яркими окнами и лампами, контрастные сцены — выравнивает свет и тени без пересветов и ореолов (аналог Lightroom HDR).
                    </p>
                    <p>
                      <b>Скорость и устройства:</b> быстро работает на ПК и флагманских смартфонах с JPEG/HEIC (аппаратное декодирование). Файлы RAW/DNG (48–50 МП) на телефоне обрабатываются дольше из-за дебайеризации.
                    </p>
                  </div>
                  <div className="mode-guide-item">
                    <strong>Дополнительные параметры</strong>
                    <p>
                      <b>Выравнивание (Ward MTB):</b> включайте при съёмке с рук; на штативе можно отключить для ускорения.
                    </p>
                    <p>
                      <b>Ghost Removal:</b> убирает двоение движущихся объектов (люди, ветки, шторы). На полностью статичной сцене можно выключить.
                    </p>
                  </div>
                </>
              )}
            </div>
          )}

          {mode === 'focus' && (
            <label className="toggle-row">
              <span>Автосортировка по имени (0–9)</span>
              <input
                type="checkbox"
                checked={autoSortByName}
                disabled={processing}
                onChange={(e) => onToggleAutoSortByName(e.target.checked)}
              />
            </label>
          )}

          {mode === 'focus' ? (
            <>
              <div className="field">
                <div className="field-label">Алгоритм слияния</div>
                <div className="segmented">
                  {(['pyramid', 'dmap'] as FocusAlgorithm[]).map((alg) => (
                    <button
                      key={alg}
                      type="button"
                      className={`seg-btn ${focusOptions.algorithm === alg ? 'active' : ''}`}
                      onClick={() => onChangeFocusOptions({ ...focusOptions, algorithm: alg })}
                      disabled={processing}
                    >
                      {alg === 'pyramid' ? 'Пирамида (PMax)' : 'Карта резкости (DMap)'}
                    </button>
                  ))}
                </div>
                <span className="muted small">
                  {focusOptions.algorithm === 'pyramid'
                    ? 'Мультимасштабное Лапласово слияние: максимум микродеталей, волосков и текстур без ореолов.'
                    : 'Пространственно сглаженная карта фокусных плоскостей: чистые переходы на ровных фонах.'}
                </span>
              </div>

              <div className="field">
                <div className="field-label">Выравнивание и Focus Breathing</div>
                <div className="segmented three">
                  {(
                    [
                      ['affine', 'Авто (Affine)'],
                      ['homography', 'Перспектива'],
                      ['none', 'Выкл'],
                    ] as Array<[AlignmentModel, string]>
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      className={`seg-btn ${focusOptions.alignment === val ? 'active' : ''}`}
                      onClick={() => onChangeFocusOptions({ ...focusOptions, alignment: val })}
                      disabled={processing}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="field">
                <div className="field-label">Режим разрешения</div>
                <div className="segmented">
                  {(
                    [
                      ['full', 'Полное качество'],
                      ['preview', 'Предпросмотр (1600px)'],
                    ] as Array<[QualityMode, string]>
                  ).map(([q, label]) => (
                    <button
                      key={q}
                      type="button"
                      className={`seg-btn ${focusOptions.quality === q ? 'active' : ''}`}
                      onClick={() => onChangeFocusOptions({ ...focusOptions, quality: q })}
                      disabled={processing}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </>
          ) : (
            <>
              <label className="toggle-row">
                <span>Автосортировка по экспозиции (EV)</span>
                <input
                  type="checkbox"
                  checked={hdrOptions.autoSortByEv}
                  disabled={processing}
                  onChange={(e) =>
                    onChangeHdrOptions({ ...hdrOptions, autoSortByEv: e.target.checked })
                  }
                />
              </label>

              <label className="toggle-row">
                <span>Выравнивание кадров (Ward MTB)</span>
                <input
                  type="checkbox"
                  checked={hdrOptions.align}
                  disabled={processing}
                  onChange={(e) =>
                    onChangeHdrOptions({ ...hdrOptions, align: e.target.checked })
                  }
                />
              </label>

              <label className="toggle-row">
                <span>Подавление двоения (Ghost Removal)</span>
                <input
                  type="checkbox"
                  checked={hdrOptions.ghostRemoval}
                  disabled={processing}
                  onChange={(e) =>
                    onChangeHdrOptions({ ...hdrOptions, ghostRemoval: e.target.checked })
                  }
                />
              </label>

              <div className="field">
                <div className="field-label">
                  <span>Вытягивание деталей и ДД</span>
                  <span>{Math.round(hdrOptions.toneStrength * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={Math.round(hdrOptions.toneStrength * 100)}
                  disabled={processing}
                  onChange={(e) =>
                    onChangeHdrOptions({
                      ...hdrOptions,
                      toneStrength: Number(e.target.value) / 100,
                    })
                  }
                />
              </div>
              <div className="field">
                <div className="field-label">
                  <span>Насыщенность</span>
                  <span>{Math.round(hdrOptions.saturation * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={80}
                  max={145}
                  value={Math.round(hdrOptions.saturation * 100)}
                  disabled={processing}
                  onChange={(e) =>
                    onChangeHdrOptions({
                      ...hdrOptions,
                      saturation: Number(e.target.value) / 100,
                    })
                  }
                />
              </div>

              <div className="field">
                <div className="field-label">Режим разрешения</div>
                <div className="segmented">
                  {(
                    [
                      ['full', 'Полное качество'],
                      ['preview', 'Предпросмотр (1600px)'],
                    ] as Array<[QualityMode, string]>
                  ).map(([q, label]) => (
                    <button
                      key={q}
                      type="button"
                      className={`seg-btn ${hdrOptions.quality === q ? 'active' : ''}`}
                      onClick={() => onChangeHdrOptions({ ...hdrOptions, quality: q })}
                      disabled={processing}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}

          {processing && progress ? (
            <div className="progress-box">
              <div className="stats-row" style={{ color: 'var(--text)' }}>
                <strong>{progress.stage}</strong>
                <span>{progress.percent}%</span>
              </div>
              <div className="progress-track">
                <div className="progress-fill" style={{ width: `${progress.percent}%` }} />
              </div>
              {progress.detail && (
                <div className="muted small">{progress.detail}</div>
              )}
              <button type="button" className="btn btn-danger btn-block" onClick={onCancel}>
                <XCircle size={18} /> Отменить обработку
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="btn btn-primary btn-block"
              disabled={validCount < 2 || loadingThumbs}
              onClick={onRun}
            >
              <Play size={18} />
              {validCount < 2
                ? 'Загрузите минимум 2 фото'
                : mode === 'focus'
                  ? `Объединить резкость (${validCount} кадр.)`
                  : `Объединить HDR (${validCount} кадр.)`}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
