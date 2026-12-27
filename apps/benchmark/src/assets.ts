/**
 * Resolves static assets under `public/` relative to Vite's `BASE_URL`
 * into an absolute URL (when in the browser) so both main-thread `fetch()`
 * and Web Workers (e.g. Three.js `DRACOLoader`) work seamlessly at `/`
 * and at subpaths like `/bary-web/` on GitHub Pages.
 */
export function assetUrl(path: string): string {
  const base = import.meta.env.BASE_URL || './';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  const normalizedPath = path.startsWith('/') ? path.slice(1) : path;
  const rel = `${normalizedBase}${normalizedPath}`;
  if (typeof document !== 'undefined' && document.baseURI) {
    return new URL(rel, document.baseURI).href;
  }
  return rel;
}
