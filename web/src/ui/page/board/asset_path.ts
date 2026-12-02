// Where Excalidraw finds its fonts (WP-10.16, ADR-0013 §3). The CSP allows fonts only from the
// site, so they are served at /excalidraw-assets/fonts/ (vite.config.ts copies them from the
// package into the build and serves them in development) and EXCALIDRAW_ASSET_PATH points there.
// Excalidraw reads it when its chunk first runs, so BoardBlock (in the page's chunk) imports this
// module; BoardStage imports it too, for any other way in.
declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string | string[];
  }
}

export const EXCALIDRAW_ASSETS = `${import.meta.env.BASE_URL}excalidraw-assets/`;

window.EXCALIDRAW_ASSET_PATH = EXCALIDRAW_ASSETS;

// Excalidraw also lists a copy of each font on esm.sh after ours. The CSP refuses it (with a
// console error per font, two hundred and more) and nothing should be fetched from there, so the
// fonts it makes keep only the site's own source.
const ESM = /\s*,?\s*url\(https:\/\/esm\.sh\/@excalidraw\/[^)]*\)\s*(?:format\([^)]*\))?/g;
const Native = typeof FontFace === 'undefined' ? null : FontFace;
if (Native && !(Native as { saverSiteOnly?: boolean }).saverSiteOnly) {
  class SiteFontFace extends Native {
    static saverSiteOnly = true;
    constructor(family: string, source: string | BufferSource, descriptors?: FontFaceDescriptors) {
      const own =
        typeof source === 'string' && source.includes('esm.sh/@excalidraw')
          ? source.replace(ESM, '').replace(/^\s*,\s*/, '')
          : source;
      super(family, own || source, descriptors);
    }
  }
  window.FontFace = SiteFontFace;
}
