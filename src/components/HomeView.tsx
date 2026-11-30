import { Layers, ShieldCheck, SunMedium, ArrowRight } from 'lucide-react';
import type { AppMode } from '../engine/types';

interface HomeViewProps {
  onSelectMode: (mode: Exclude<AppMode, 'home'>) => void;
}

export function HomeView({ onSelectMode }: HomeViewProps) {
  return (
    <div className="main-content">
      <div className="hero-intro">
        <h2>Мобильная студия стекинга</h2>
        <p>
          Объединяйте серии Focus Bracketing и Exposure Bracketing в максимальном качестве прямо на устройстве.
        </p>
      </div>

      <div className="feature-grid">
        <button
          type="button"
          className="feature-card"
          onClick={() => onSelectMode('focus')}
        >
          <div className="feature-icon">
            <Layers size={26} />
          </div>
          <div>
            <h3>Focus Stacking</h3>
            <p>
              Автоматическое выравнивание с компенсацией Focus Breathing и мультимасштабное слияние
              резких участков без ореолов и двоения.
            </p>
          </div>
          <div className="feature-meta">
            <span className="pill pill-accent">Laplacian Pyramid</span>
            <span className="pill">Карта резкости</span>
            <span className="pill">ECC + ORB Alignment</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: '#38bdf8', fontWeight: 700, fontSize: '0.9rem' }}>
            Открыть Focus Stacking <ArrowRight size={16} />
          </div>
        </button>

        <button
          type="button"
          className="feature-card feature-card-hdr"
          onClick={() => onSelectMode('hdr')}
        >
          <div className="feature-icon" style={{ background: 'linear-gradient(135deg, #818cf8 0%, #c084fc 100%)' }}>
            <SunMedium size={26} />
          </div>
          <div>
            <h3>Exposure Bracketing / HDR</h3>
            <p>
              Анализ EXIF, сортировка по EV, выравнивание Ward MTB, подавление движения и
              естественный или расширенный HDR с 16-bit TIFF.
            </p>
          </div>
          <div className="feature-meta">
            <span className="pill pill-accent">Mertens Fusion</span>
            <span className="pill">32-bit Radiance HDR</span>
            <span className="pill">16-bit TIFF</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: '#a5b4fc', fontWeight: 700, fontSize: '0.9rem' }}>
            Открыть HDR Merging <ArrowRight size={16} />
          </div>
        </button>
      </div>

      <div className="panel">
        <div className="panel-header">
          <h4 className="panel-title">Поддерживаемые форматы</h4>
          <span className="pill">Локально в WASM</span>
        </div>
        <div className="feature-meta">
          <span className="pill pill-accent">JPEG / JPG</span>
          <span className="pill pill-accent">PNG</span>
          <span className="pill pill-accent">HEIC / HEIF</span>
          <span className="pill">Adobe DNG</span>
          <span className="pill">Sony ARW</span>
          <span className="pill">Fujifilm RAF (вкл. X-Trans)</span>
          <span className="pill">Canon CR2 / CR3</span>
          <span className="pill">Nikon NEF</span>
          <span className="pill">Olympus ORF</span>
          <span className="pill">Panasonic RW2</span>
        </div>
      </div>

      <div className="privacy-banner">
        <ShieldCheck size={22} style={{ flexShrink: 0, color: '#34d399', marginTop: 2 }} />
        <div>
          <strong>100% приватная обработка на устройстве.</strong> Фотографии декодируются и
          объединяются локально в Web Worker через WebAssembly (OpenCV, FlashRaw, libheif) и никогда не
          отправляются на сторонние серверы.
        </div>
      </div>
    </div>
  );
}
