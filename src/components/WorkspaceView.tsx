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
  const [openHelpKey, setOpenHelpKey] = useState<string | null>(null);
  const toggleHelp = (key: string) => setOpenHelpKey((prev) => (prev === key ? null : key));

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
          <h3 className="panel-title">Параметры обработки</h3>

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
                <div className="field-label">
                  <span>Алгоритм слияния</span>
                  <button
                    type="button"
                    className={`help-icon-btn ${openHelpKey === 'focus-alg' ? 'active' : ''}`}
                    onClick={() => toggleHelp('focus-alg')}
                    aria-label="Пояснение к алгоритму слияния"
                  >
                    <HelpCircle size={14} />
                  </button>
                </div>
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
                {openHelpKey === 'focus-alg' && (
                  <div className="mode-guide-card">
                    {focusOptions.algorithm === 'pyramid' ? (
                      <div className="mode-guide-item">
                        <strong>Пирамида (PMax) — быстрее (1 проход)</strong>
                        <p>
                          <b>Для чего:</b> макросъёмка насекомых, тонкие волоски, щетинки, усики и сложные текстуры без ореолов.
                        </p>
                        <p>
                          <b>Скорость и устройства:</b> в 1.5–2 раза быстрее карты резкости на любых устройствах (смартфоны и ПК). Оптимально для серий из 10–30 кадров.
                        </p>
                      </div>
                    ) : (
                      <div className="mode-guide-item">
                        <strong>Карта резкости (DMap) — чище гладкий фон (2 прохода)</strong>
                        <p>
                          <b>Для чего:</b> предметная съёмка и объекты на ровном размытом фоне (боке), где важно убрать шум между плоскостями фокуса.
                        </p>
                        <p>
                          <b>Скорость и устройства:</b> медленнее (2 прохода). На флагманах (iPhone Pro, Galaxy S Ultra) и ПК быстро до 12–20 МП; для 24–50 МП от 15 кадров быстрее «Пирамида» или «Предпросмотр».
                        </p>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="field">
                <div className="field-label">
                  <span>Выравнивание и Focus Breathing</span>
                  <button
                    type="button"
                    className={`help-icon-btn ${openHelpKey === 'focus-align' ? 'active' : ''}`}
                    onClick={() => toggleHelp('focus-align')}
                    aria-label="Пояснение к выравниванию"
                  >
                    <HelpCircle size={14} />
                  </button>
                </div>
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
                {openHelpKey === 'focus-align' && (
                  <div className="mode-guide-card">
                    <div className="mode-guide-item">
                      {focusOptions.alignment === 'affine' && (
                        <>
                          <strong>Авто (Affine) — универсальный</strong>
                          <p>
                            <b>Для чего:</b> съёмка с рук, макрорельсы и объективы с Focus Breathing (компенсирует сдвиг, поворот и масштаб).
                          </p>
                          <p>
                            <b>Скорость:</b> быстрый, оптимальный баланс на ПК и смартфонах.
                          </p>
                        </>
                      )}
                      {focusOptions.alignment === 'homography' && (
                        <>
                          <strong>Перспектива — при наклоне камеры</strong>
                          <p>
                            <b>Для чего:</b> серии с рук под углом, где есть перспективные искажения между кадрами.
                          </p>
                          <p>
                            <b>Скорость:</b> чуть медленнее Affine на этапе расчёта матрицы.
                          </p>
                        </>
                      )}
                      {focusOptions.alignment === 'none' && (
                        <>
                          <strong>Выкл — максимальная скорость</strong>
                          <p>
                            <b>Для чего:</b> жёсткая фиксация на штативе/стенде без Focus Breathing.
                          </p>
                          <p>
                            <b>Скорость:</b> пропускает этап выравнивания и геометрическую трансформацию кадров.
                          </p>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>

              <div className="field">
                <div className="field-label">
                  <span>Режим разрешения</span>
                  <button
                    type="button"
                    className={`help-icon-btn ${openHelpKey === 'focus-quality' ? 'active' : ''}`}
                    onClick={() => toggleHelp('focus-quality')}
                    aria-label="Пояснение к разрешению"
                  >
                    <HelpCircle size={14} />
                  </button>
                </div>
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
                {openHelpKey === 'focus-quality' && (
                  <div className="mode-guide-card">
                    <div className="mode-guide-item">
                      {focusOptions.quality === 'full' ? (
                        <>
                          <strong>Полное качество — оригинал без сжатия</strong>
                          <p>
                            <b>Для чего:</b> финальный экспорт в 16-bit TIFF/PNG/JPEG. На 24–50 МП и 15+ кадрах занимает больше времени на телефоне.
                          </p>
                        </>
                      ) : (
                        <>
                          <strong>Предпросмотр (1600px) — в 4–10 раз быстрее</strong>
                          <p>
                            <b>Для чего:</b> быстрая проверка резкости и выравнивания на смартфоне перед финальной сборкой в полном качестве.
                          </p>
                        </>
                      )}
                    </div>
                  </div>
                )}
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

              <div className="field">
                <div className="toggle-row">
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    Выравнивание кадров (Ward MTB)
                    <button
                      type="button"
                      className={`help-icon-btn ${openHelpKey === 'hdr-align' ? 'active' : ''}`}
                      onClick={() => toggleHelp('hdr-align')}
                      aria-label="Пояснение к Ward MTB"
                    >
                      <HelpCircle size={14} />
                    </button>
                  </span>
                  <input
                    type="checkbox"
                    checked={hdrOptions.align}
                    disabled={processing}
                    onChange={(e) =>
                      onChangeHdrOptions({ ...hdrOptions, align: e.target.checked })
                    }
                  />
                </div>
                {openHelpKey === 'hdr-align' && (
                  <div className="mode-guide-card">
                    <div className="mode-guide-item">
                      <strong>Ward MTB — выравнивание разных экспозиций</strong>
                      <p>
                        <b>Для чего:</b> съёмка с рук — совмещает кадры с разной яркостью. На штативе можно выключить для ускорения.
                      </p>
                    </div>
                  </div>
                )}
              </div>

              <div className="field">
                <div className="toggle-row">
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    Подавление двоения (Ghost Removal)
                    <button
                      type="button"
                      className={`help-icon-btn ${openHelpKey === 'hdr-ghost' ? 'active' : ''}`}
                      onClick={() => toggleHelp('hdr-ghost')}
                      aria-label="Пояснение к Ghost Removal"
                    >
                      <HelpCircle size={14} />
                    </button>
                  </span>
                  <input
                    type="checkbox"
                    checked={hdrOptions.ghostRemoval}
                    disabled={processing}
                    onChange={(e) =>
                      onChangeHdrOptions({ ...hdrOptions, ghostRemoval: e.target.checked })
                    }
                  />
                </div>
                {openHelpKey === 'hdr-ghost' && (
                  <div className="mode-guide-card">
                    <div className="mode-guide-item">
                      <strong>Ghost Removal — защита от смаза</strong>
                      <p>
                        <b>Для чего:</b> убирает «призраков» от движущихся объектов (люди, ветки, шторы). На статичной сцене можно выключить.
                      </p>
                    </div>
                  </div>
                )}
              </div>

              <div className="field">
                <div className="field-label">
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    Вытягивание деталей и ДД
                    <button
                      type="button"
                      className={`help-icon-btn ${openHelpKey === 'hdr-tone' ? 'active' : ''}`}
                      onClick={() => toggleHelp('hdr-tone')}
                      aria-label="Пояснение к HDR"
                    >
                      <HelpCircle size={14} />
                    </button>
                  </span>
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
                {openHelpKey === 'hdr-tone' && (
                  <div className="mode-guide-card">
                    <div className="mode-guide-item">
                      <strong>32-bit Linear HDR + Bilateral Tone Mapping</strong>
                      <p>
                        <b>Для чего:</b> интерьеры с яркими окнами и лампами — выравнивает свет и тени без пересветов и ореолов (аналог Lightroom HDR).
                      </p>
                      <p>
                        <b>Скорость и устройства:</b> быстро на ПК и смартфонах с JPEG/HEIC (аппаратное декодирование); 48–50 МП RAW/DNG на телефоне дольше из-за дебайеризации.
                      </p>
                    </div>
                  </div>
                )}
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
                <div className="field-label">
                  <span>Режим разрешения</span>
                  <button
                    type="button"
                    className={`help-icon-btn ${openHelpKey === 'hdr-quality' ? 'active' : ''}`}
                    onClick={() => toggleHelp('hdr-quality')}
                    aria-label="Пояснение к разрешению HDR"
                  >
                    <HelpCircle size={14} />
                  </button>
                </div>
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
                {openHelpKey === 'hdr-quality' && (
                  <div className="mode-guide-card">
                    <div className="mode-guide-item">
                      {hdrOptions.quality === 'full' ? (
                        <>
                          <strong>Полное качество — максимум деталей</strong>
                          <p>
                            <b>Для чего:</b> финальный экспорт в 16-bit TIFF/PNG/JPEG без потери разрешения.
                          </p>
                        </>
                      ) : (
                        <>
                          <strong>Предпросмотр (1600px) — в 4–10 раз быстрее</strong>
                          <p>
                            <b>Для чего:</b> быстрый подбор ползунков тонов и насыщенности на телефоне перед финальной сборкой.
                          </p>
                        </>
                      )}
                    </div>
                  </div>
                )}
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
