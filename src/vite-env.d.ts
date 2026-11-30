/// <reference types="vite/client" />

declare module 'piexifjs' {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const piexif: any;
  export default piexif;
}

declare module 'libheif-js/libheif-wasm/libheif-bundle.mjs' {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const factory: () => any;
  export default factory;
}
