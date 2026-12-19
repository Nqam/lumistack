# LumiStack — Focus Stacking и HDR (Web + Native Android)

**Веб-версия (GitHub Pages):** https://nqam.github.io/lumistack/  
**Android APK (Native C++ / многопоточно):** [Скачать LumiStack-android.apk](https://github.com/Nqam/lumistack/releases/latest/download/LumiStack-android.apk) (также лежит в [`apk/LumiStack-android.apk`](apk/LumiStack-android.apk))

**LumiStack** развивается параллельно в двух полноценных версиях с единой логикой обработки:
1. **Web / PWA** — работает прямо в браузере смартфона или ПК через WebAssembly и Web Worker без установки.
2. **Native Android (`android/`)** — нативное приложение на Kotlin + Jetpack Compose + OpenCV 4.10 C++ (использует все ядра CPU, нативную память без ограничений браузерного WASM, аппаратный `ImageDecoder` и прямое сохранение в галерею `Pictures/LumiStack`).

---

## Основные возможности

### 1. Focus Stacking
- **Выравнивание и компенсация Focus Breathing**: автоматическая регистрация кадров через OpenCV `findTransformECC` (`MOTION_AFFINE` / `MOTION_HOMOGRAPHY`) с пошаговой цепочкой от центрального опорного кадра, резервным переключением на `MOTION_TRANSLATION` и `ORB + BFMatcher + RANSAC`, а также автоматическим расчётом общей пересекающейся области (`commonROI`) без чёрных рамок.
- **Два проверенных алгоритма слияния**:
  - **Пирамидальное слияние (`pyramid`, PMax)**: мультимасштабная Лапласова пирамида (`CV_32FC3`, 3–7 уровней) с оценкой локальной энергии (Лапласиан + градиенты Собеля, сглаженные Гауссианом) и степенным слиянием, сохраняющим тонкие волоски, ворсинки и микротекстуры без ореолов.
  - **Карта резкости (`dmap`)**: выделение фокусных плоскостей с пространственным сглаживанием весовых карт и блендингом Бёрта–Адельсона + визуализация **Карты резкости (Focus Map)**.

### 2. Exposure Bracketing / HDR Merging
- **Анализ EXIF и автосортировка**: чтение `ExposureTime`, `FNumber`, `ISO`, `ExposureBiasValue` через `exifr` / `flashraw` (или оценку средней яркости при отсутствии EXIF) и автоматическая сортировка от самого тёмного кадра к самому светлому.
- **Выравнивание Ward MTB**: устойчивое к ±3+ EV перепадам экспозиции выравнивание `cv.AlignMTB` (Median Threshold Bitmaps).
- **Подавление двоения (Ghost Removal)**: нормализация яркости к опорному кадру `0 EV` и снижение весов в зонах движения объектов.
- **Два стиля результата**:
  - **Естественный HDR (`natural`)**: мультимасштабная Exposure Fusion (Tom Mertens et al., 2007) — контраст, насыщенность и оптимальная экспонированность без неестественного HDR-эффекта.
  - **Расширенный HDR (`extended`)**: линеаризация в 32-bit Float HDR Radiance Map, адаптивный глобальный Tone Mapping (Reinhard с динамическим запасом по светам) и мультимасштабное локальное восстановление деталей в светах и тенях.

### 3. Поддержка форматов и честные ограничения
- **JPEG / JPG, PNG, WebP**: нативное декодирование `createImageBitmap` + чтение/перенос EXIF (`exifr` + `piexifjs`).
- **HEIC / HEIF**: нативно в Safari / iOS, автоматический динамически загружаемый fallback на `libheif-js` (WASM) в Chrome / Firefox / Edge.
- **RAW (`DNG`, `Sony ARW`, `Fujifilm RAF` вкл. X-Trans, `Canon CR2/CR3`, `Nikon NEF`, `Olympus ORF`, `Panasonic RW2`)**: честный полносенсорный демозаик через `flashraw` (Rust/WASM SIMD). Приложение **никогда** не выдаёт встроенный JPEG-превью за декодированный RAW: при неподдерживаемой проприетарной компрессии выводится понятное сообщение с рекомендацией конвертации в DNG или JPEG.

### 4. Производительность, 24–60+ МП и экспорт
- **Web Worker (`processing.worker.ts`)**: интерфейс не зависает, поддерживается мгновенная отмена (`worker.terminate()`).
- **Потоковая и тайловая обработка (Tiled Processing)**: автоматическое переключение на перекрывающиеся тайлы с косинусным слиянием границ при высоком разрешении (проверено на отсутствие швов: MAE 0.05/255).
- **Экспорт без скрытого сжатия**:
  - **JPEG (90–100%)** в полном разрешении с переносом EXIF (где доступно).
  - **PNG** (без потерь, полное разрешение).
  - **16-bit TIFF** (несжатый Baseline TIFF 6.0 48-bit RGB напрямую из `Float32Array`).
- **Сохранение на смартфоне**: системное меню «Поделиться» (`Web Share API` с файлами) для сохранения в галерею/фото и прямое скачивание в файлы.

---

## Исследование и архитектура

Подробное сравнение открытых решений на GitHub (`@techstark/opencv-js`, `PetteriAimonen/focus-stack`, `flashraw`, `libraw-wasm`, `libheif-js`, `exifr`, `piexifjs`) и обоснование выбора технологий находятся в [docs/RESEARCH.md](docs/RESEARCH.md). Список лицензий сторонних библиотек — в [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

---

## Локальный запуск и тестирование

```bash
# Установка зависимостей
npm install

# Запуск в режиме разработки
npm run dev

# Проверка типов и production-сборка
npm run build

# Запуск алгоритмических тестов (Focus Stacking 3/5/10/20, HDR 3/5/7, Tiling, TIFF 16-bit, FlashRaw/libheif)
npm test
```

## Сборка Android-версии (APK)

```bash
cd android
./gradlew testDebugUnitTest assembleRelease
```

Готовый подписанный APK формируется в `android/app/build/outputs/apk/release/app-release.apk`. Автоматическая сборка APK в CI настроена через `.github/workflows/android-apk.yml`.

## Публикация на GitHub Pages

Репозиторий настроен на автоматическую публикацию веб-версии через `.github/workflows/deploy.yml` при каждом push в ветку `main` с `VITE_BASE_PATH=/lumistack/` и относительными путями PWA (`./manifest.webmanifest`, `./sw.js`).
