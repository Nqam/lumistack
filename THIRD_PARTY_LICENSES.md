# Third-Party Licenses & Attributions

LumiStack uses the following open-source libraries, all running locally in the user's browser:

| Package | Version | License | Role | Repository |
|---|---|---|---|---|
| `@techstark/opencv-js` | 5.0.0-release.1 | Apache-2.0 | WebAssembly OpenCV (ECC, ORB, Pyramids, Filters) | https://github.com/TechStark/opencv-js |
| `flashraw` | 0.5.3 | MIT OR Apache-2.0 | Rust/WASM Camera RAW decoder (DNG, ARW, RAF, CR2/3, NEF, ORF, RW2) | https://github.com/ybouane/flashraw |
| `libheif-js` | 1.23.5 | LGPL-3.0 | Emscripten WASM HEIC/HEIF fallback decoder (loaded dynamically as separate chunk) | https://github.com/catdad-experiments/libheif-js |
| `exifr` | 7.1.3 | MIT | EXIF & camera metadata parser | https://github.com/MikeKovarik/exifr |
| `piexifjs` | 1.0.6 | MIT | EXIF segment writer for JPEG export | https://github.com/hMatoba/piexifjs |
| `react` / `react-dom` | 19.x | MIT | UI library | https://github.com/facebook/react |
| `lucide-react` | 1.x | ISC | UI icons | https://github.com/lucide-icons/lucide |

## LGPL-3.0 Notice (`libheif-js`)
`libheif-js` is licensed under the GNU Lesser General Public License v3.0 (LGPL-3.0). It is bundled as a separate, dynamically imported JavaScript/WASM chunk (`vendor-heif`) and only fetched by browsers that lack native HEIC decoding. Source code and unmodified upstream builds are available at https://github.com/catdad-experiments/libheif-js and https://github.com/strukturag/libheif.
