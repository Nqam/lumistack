import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles/app.css';

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    const hadController = Boolean(navigator.serviceWorker.controller);
    const loadTime = Date.now();
    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      // Only auto-reload during initial startup on the home screen so entering a mode or picking files is never interrupted
      const onHome = !window.location.hash || window.location.hash === '#';
      if (!hadController || refreshing || !onHome || Date.now() - loadTime > 5000) return;
      refreshing = true;
      window.location.reload();
    });

    navigator.serviceWorker
      .register('./sw.js', { updateViaCache: 'none' })
      .then((reg) => reg.update().catch(() => undefined))
      .catch(() => {
        // Non-fatal if SW registration fails
      });
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
