/** HTML pages under assets/web, bundled as assets (see metro.config.js). */
declare module '*.html' {
  const asset: number;
  export default asset;
}
