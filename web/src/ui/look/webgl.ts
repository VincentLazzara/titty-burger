// Whether this browser can draw a live backdrop (WP-10.27, R-44): WebGL2, probed once per tab.
// Paper's ShaderMount throws without it; every live layer shows its CSS gradient instead.
let probed: boolean | null = null;

export function hasWebGL2(): boolean {
  if (probed !== null) return probed;
  probed = false;
  try {
    if (typeof document === 'undefined') return probed;
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') as WebGL2RenderingContext | null;
    if (gl) {
      probed = true;
      // Give the probe's context back at once: browsers keep only a few.
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
  } catch {
    probed = false;
  }
  return probed;
}

/** A mount failed although the probe passed (a lost or refused context): use CSS from now on. */
export function markWebGLBroken(): void {
  probed = false;
}

export function resetWebGLProbe(): void {
  probed = null;
}

let paper: Promise<typeof import('./paper')> | null = null;

/** Paper Shaders' chunk, loaded once (the first live canvas or still frame). */
export function loadPaper(): Promise<typeof import('./paper')> {
  paper ??= import('./paper').catch((e) => {
    paper = null;
    throw e;
  });
  return paper;
}
