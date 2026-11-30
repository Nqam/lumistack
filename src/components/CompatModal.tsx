import { X } from 'lucide-react';
import { canUseWebShareFiles } from '../engine/exporter';

interface CompatModalProps {
  onClose: () => void;
}

export function CompatModal({ onClose }: CompatModalProps) {
  const hasWasm = typeof WebAssembly === 'object';
  const hasWorker = typeof Worker === 'function';
  const hasOffscreen = typeof OffscreenCanvas !== 'undefined';
  const hasShare = canUseWebShareFiles();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const devMem = (navigator as any).deviceMemory as number | undefined;
  const cores = navigator.hardwareConcurrency || 4;

  const row = (label: string, value: string, ok = true) => (
    <div className="toggle-row">
      <span>{label}</span>
      <span style={{ color: ok ? 'var(--success)' : 'var(--warn)', fontWeight: 700 }}>{value}</span>
    </div>
  );

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <h3 className="panel-title">Совместимость устройства и технологии</h3>
          <button type="button" className="mini-btn" onClick={onClose} aria-label="Закрыть">
            <X size={18} />
          </button>
        </div>

        {row('WebAssembly (WASM)', hasWasm ? 'Поддерживается' : 'Не поддерживается', hasWasm)}
        {row('Web Workers (фон)', hasWorker ? 'Поддерживается' : 'Нет', hasWorker)}
        {row('OffscreenCanvas', hasOffscreen ? 'Да' : 'Ограниченно', hasOffscreen)}
        {row('Web Share (в галерею)', hasShare ? 'Доступен' : 'Через скачивание', hasShare)}
        {row('Ядер CPU', `${cores}`, true)}
        {row('Оценка RAM браузера', devMem ? `${devMem} ГБ` : 'Скрыта браузером', true)}

        <p className="muted small" style={{ margin: 0 }}>
          Для 24–60+ МП снимков LumiStack автоматически включает потоковую и тайловую обработку,
          освобождая память после каждого этапа. Если отдельные проприетарные RAW-файлы (например,
          новые сжатые форматы) не поддерживаются декодером FlashRaw, приложение сообщит об этом без
          сбоя и предложит конвертацию в DNG или JPEG.
        </p>

        <button type="button" className="btn btn-primary" onClick={onClose}>
          Понятно
        </button>
      </div>
    </div>
  );
}
