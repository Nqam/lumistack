import { Layers, ShieldCheck, SunMedium, ArrowRight, Smartphone } from 'lucide-react';
import type { AppMode } from '../engine/types';

interface HomeViewProps {
  onSelectMode: (mode: Exclude<AppMode, 'home'>) => void;
}

export function HomeView({ onSelectMode }: HomeViewProps) {
  return (
    <div className="main-content">
      <div className="hero-intro">
        <h2>Фотостудия стекинга</h2>
        <p>
          Объединение Focus Bracketing и Exposure Bracketing (HDR) на устройстве без потери качества.
        </p>
      </div>

      <div className="feature-grid">
        <button
          type="button"
          className="feature-card"
          onClick={() => onSelectMode('focus')}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div className="feature-icon">
              <Layers size={22} />
            </div>
            <span className="sim-pill">Focus Bracketing</span>
          </div>
          <div>
            <h3>Focus Stacking</h3>
            <p>
              Автовыравнивание с компенсацией Focus Breathing и мультимасштабное пирамидальное
              слияние резких областей без ореолов и двоения.
            </p>
          </div>
          <div className="card-meta-row">
            <span className="chip">Laplacian Pyramid</span>
            <span className="chip">Карта резкости</span>
            <span className="chip">ECC + ORB</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--accent)', fontWeight: 600, fontSize: '13.5px' }}>
            Открыть Focus Stacking <ArrowRight size={15} />
          </div>
        </button>

        <button
          type="button"
          className="feature-card"
          onClick={() => onSelectMode('hdr')}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div className="feature-icon">
              <SunMedium size={22} />
            </div>
            <span className="sim-pill">HDR / Bracketing</span>
          </div>
          <div>
            <h3>Exposure Bracketing / HDR</h3>
            <p>
              Анализ EXIF, сортировка по EV, выравнивание Ward MTB, подавление движения и
              32-bit Linear HDR с Bilateral Tone Mapping и экспортом в 16-bit TIFF.
            </p>
          </div>
          <div className="card-meta-row">
            <span className="chip">32-bit Radiance</span>
            <span className="chip">Bilateral Tone Map</span>
            <span className="chip">16-bit TIFF</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--accent)', fontWeight: 600, fontSize: '13.5px' }}>
            Открыть HDR Merging <ArrowRight size={15} />
          </div>
        </button>
      </div>

      <div className="panel">
        <div className="panel-header">
          <h4 className="panel-title">Поддерживаемые форматы</h4>
          <span className="sim-pill">Локально в WASM</span>
        </div>
        <div className="card-meta-row">
          <span className="chip active">JPEG / JPG</span>
          <span className="chip active">PNG</span>
          <span className="chip active">HEIC / HEIF</span>
          <span className="chip">Adobe DNG</span>
          <span className="chip">Sony ARW</span>
          <span className="chip">Fujifilm RAF (X-Trans)</span>
          <span className="chip">Canon CR2 / CR3</span>
          <span className="chip">Nikon NEF</span>
          <span className="chip">Olympus ORF</span>
          <span className="chip">Panasonic RW2</span>
        </div>
      </div>

      <div className="panel">
        <div className="panel-header">
          <h4 className="panel-title">Android-приложение (Native C++ / Многопоточно)</h4>
          <span className="sim-pill">APK · arm64</span>
        </div>
        <p className="muted small" style={{ margin: 0 }}>
          Для максимальной скорости на смартфонах: использует все ядра процессора и всю доступную ОЗУ
          нативного OpenCV 4.10 C++ без ограничений браузерного WebAssembly.
        </p>
        <a
          className="btn btn-primary"
          href="https://github.com/Nqam/lumistack/releases/latest/download/LumiStack-android.apk"
          target="_blank"
          rel="noopener noreferrer"
          style={{ textDecoration: 'none', alignSelf: 'flex-start' }}
        >
          <Smartphone size={16} /> Скачать LumiStack-android.apk
        </a>
      </div>

      <div className="privacy-banner">
        <ShieldCheck size={20} style={{ flexShrink: 0, color: 'var(--success)', marginTop: 1 }} />
        <div>
          <strong>100% локальная обработка.</strong> Декодирование и объединение выполняются в Web
          Worker через WebAssembly (OpenCV, FlashRaw, libheif) прямо на вашем устройстве.
        </div>
      </div>
    </div>
  );
}
