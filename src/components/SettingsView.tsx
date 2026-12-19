import { Download, ExternalLink, Monitor, Moon, RefreshCw, Smartphone, Sun } from 'lucide-react';
import { canUseWebShareFiles, type ExportFormat } from '../engine/exporter';
import type { QualityMode } from '../engine/types';
import {
  APP_VERSION,
  GITHUB_RELEASES_URL,
  GITHUB_REPO_URL,
  type WebUpdateInfo,
} from '../utils/updateChecker';

interface SettingsViewProps {
  theme: 'dark' | 'light';
  layout: 'mobile' | 'desktop';
  defaultQuality: QualityMode;
  defaultExportFormat: ExportFormat;
  defaultJpegQuality: number;
  autoSortByName: boolean;
  autoCheckUpdates: boolean;
  checkingUpdate: boolean;
  updateInfo: WebUpdateInfo | null;
  updateStatusText: string | null;
  onChangeTheme: (theme: 'dark' | 'light') => void;
  onChangeLayout: (layout: 'mobile' | 'desktop') => void;
  onChangeDefaultQuality: (q: QualityMode) => void;
  onChangeDefaultExportFormat: (fmt: ExportFormat) => void;
  onChangeDefaultJpegQuality: (q: number) => void;
  onToggleAutoSortByName: (enabled: boolean) => void;
  onToggleAutoCheckUpdates: (enabled: boolean) => void;
  onCheckUpdates: () => void;
}

export function SettingsView({
  theme,
  layout,
  defaultQuality,
  defaultExportFormat,
  defaultJpegQuality,
  autoSortByName,
  autoCheckUpdates,
  checkingUpdate,
  updateInfo,
  updateStatusText,
  onChangeTheme,
  onChangeLayout,
  onChangeDefaultQuality,
  onChangeDefaultExportFormat,
  onChangeDefaultJpegQuality,
  onToggleAutoSortByName,
  onToggleAutoCheckUpdates,
  onCheckUpdates,
}: SettingsViewProps) {
  const hasWasm = typeof WebAssembly === 'object';
  const hasWorker = typeof Worker === 'function';
  const hasOffscreen = typeof OffscreenCanvas !== 'undefined';
  const hasShare = canUseWebShareFiles();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const devMem = (navigator as any).deviceMemory as number | undefined;
  const cores = navigator.hardwareConcurrency || 4;

  const sysRow = (label: string, value: string, ok = true) => (
    <div className="toggle-row">
      <span>{label}</span>
      <span style={{ color: ok ? 'var(--success)' : 'var(--warn)', fontWeight: 700 }}>{value}</span>
    </div>
  );

  return (
    <div className="main-content">
      <div className="panel">
        <h3 className="panel-title">Внешний вид</h3>
        <div className="field">
          <div className="field-label">Тема оформления</div>
          <div className="segmented">
            <button
              type="button"
              className={`seg-btn ${theme === 'dark' ? 'active' : ''}`}
              onClick={() => onChangeTheme('dark')}
            >
              <Moon size={14} style={{ marginRight: 6, verticalAlign: 'middle' }} />
              Тёмная
            </button>
            <button
              type="button"
              className={`seg-btn ${theme === 'light' ? 'active' : ''}`}
              onClick={() => onChangeTheme('light')}
            >
              <Sun size={14} style={{ marginRight: 6, verticalAlign: 'middle' }} />
              Светлая
            </button>
          </div>
        </div>

        <div className="field">
          <div className="field-label">Режим интерфейса</div>
          <div className="segmented">
            <button
              type="button"
              className={`seg-btn ${layout === 'mobile' ? 'active' : ''}`}
              onClick={() => onChangeLayout('mobile')}
            >
              <Smartphone size={14} style={{ marginRight: 6, verticalAlign: 'middle' }} />
              Мобильный
            </button>
            <button
              type="button"
              className={`seg-btn ${layout === 'desktop' ? 'active' : ''}`}
              onClick={() => onChangeLayout('desktop')}
            >
              <Monitor size={14} style={{ marginRight: 6, verticalAlign: 'middle' }} />
              ПК
            </button>
          </div>
        </div>
      </div>

      <div className="panel">
        <h3 className="panel-title">Параметры по умолчанию</h3>

        <div className="field">
          <div className="field-label">Разрешение обработки</div>
          <div className="segmented">
            <button
              type="button"
              className={`seg-btn ${defaultQuality === 'full' ? 'active' : ''}`}
              onClick={() => onChangeDefaultQuality('full')}
            >
              Полное качество
            </button>
            <button
              type="button"
              className={`seg-btn ${defaultQuality === 'preview' ? 'active' : ''}`}
              onClick={() => onChangeDefaultQuality('preview')}
            >
              Предпросмотр (1600px)
            </button>
          </div>
        </div>

        <div className="field">
          <div className="field-label">Формат экспорта</div>
          <div className="segmented three">
            {(['jpeg', 'png', 'tiff16'] as ExportFormat[]).map((fmt) => (
              <button
                key={fmt}
                type="button"
                className={`seg-btn ${defaultExportFormat === fmt ? 'active' : ''}`}
                onClick={() => onChangeDefaultExportFormat(fmt)}
              >
                {fmt === 'tiff16' ? '16-bit TIFF' : fmt.toUpperCase()}
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <div className="field-label">
            <span>Качество JPEG по умолчанию</span>
            <span>{defaultJpegQuality}%</span>
          </div>
          <input
            type="range"
            min={90}
            max={100}
            value={defaultJpegQuality}
            onChange={(e) => onChangeDefaultJpegQuality(Number(e.target.value))}
          />
        </div>

        <label className="toggle-row">
          <span>Автосортировка по имени (Focus Stacking)</span>
          <input
            type="checkbox"
            checked={autoSortByName}
            onChange={(e) => onToggleAutoSortByName(e.target.checked)}
          />
        </label>
      </div>

      <div className="panel">
        <div className="panel-header">
          <h3 className="panel-title">Обновления приложения</h3>
          <span className="sim-pill">v{APP_VERSION}</span>
        </div>

        <label className="toggle-row">
          <span>Проверять обновления при запуске</span>
          <input
            type="checkbox"
            checked={autoCheckUpdates}
            onChange={(e) => onToggleAutoCheckUpdates(e.target.checked)}
          />
        </label>

        <button
          type="button"
          className="btn btn-primary"
          onClick={onCheckUpdates}
          disabled={checkingUpdate}
        >
          <RefreshCw size={16} />
          {checkingUpdate ? 'Проверка…' : 'Проверить обновления'}
        </button>

        {updateStatusText && (
          <p className="muted small" style={{ margin: 0, color: updateInfo?.hasUpdate ? 'var(--accent)' : undefined }}>
            {updateStatusText}
          </p>
        )}

        {updateInfo?.hasUpdate && (
          <div className="mode-guide-card" style={{ borderColor: 'var(--accent)' }}>
            <div className="mode-guide-item">
              <strong>Доступна новая версия v{updateInfo.latestVersion}</strong>
              {updateInfo.releaseNotes && <p>{updateInfo.releaseNotes.slice(0, 220)}</p>}
            </div>
            <a
              className="btn btn-primary"
              href={updateInfo.apkDownloadUrl ?? updateInfo.releaseUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{ textDecoration: 'none' }}
            >
              <Download size={16} /> Скачать обновление (v{updateInfo.latestVersion})
            </a>
          </div>
        )}
      </div>

      <div className="panel">
        <h3 className="panel-title">О проекте и GitHub</h3>
        <p className="muted small" style={{ margin: 0 }}>
          Исходный код веб-версии и нативного Android-приложения, а также релизы APK размещены на GitHub.
        </p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <a
            className="btn"
            href={GITHUB_REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            style={{ textDecoration: 'none', flex: 1 }}
          >
            <ExternalLink size={15} /> Репозиторий GitHub
          </a>
          <a
            className="btn"
            href={GITHUB_RELEASES_URL}
            target="_blank"
            rel="noopener noreferrer"
            style={{ textDecoration: 'none', flex: 1 }}
          >
            <Download size={15} /> Релизы (APK)
          </a>
        </div>
      </div>

      <div className="panel">
        <h3 className="panel-title">Информация о системе</h3>
        {sysRow('WebAssembly (WASM)', hasWasm ? 'Поддерживается' : 'Не поддерживается', hasWasm)}
        {sysRow('Web Workers (фон)', hasWorker ? 'Поддерживается' : 'Нет', hasWorker)}
        {sysRow('OffscreenCanvas', hasOffscreen ? 'Да' : 'Ограниченно', hasOffscreen)}
        {sysRow('Web Share (в галерею)', hasShare ? 'Доступен' : 'Через скачивание', hasShare)}
        {sysRow('Ядер CPU', `${cores}`, true)}
        {sysRow('Оценка RAM браузера', devMem ? `${devMem} ГБ` : 'Скрыта браузером', true)}
        <p className="muted small" style={{ margin: 0 }}>
          Для 24–60+ МП снимков LumiStack автоматически включает потоковую и тайловую обработку,
          освобождая память после каждого этапа.
        </p>
      </div>
    </div>
  );
}
