// The Paper Shaders side of a live backdrop (WP-10.27, R-43): mounts a live preset of
// `core/page/style` LIVE_PRESETS with the vanilla `@paper-design/shaders` ShaderMount, and draws
// still frames. This module is imported only dynamically (ShaderCanvas, stills), so the shader
// code is a chunk of its own, loaded with the first live backdrop or still frame. Everything it
// loads is inline: the shaders are strings, the noise texture is a data: PNG (CSP-safe; no eval,
// no remote fetch). Powered by Paper Shaders: https://shaders.paper.design (Apache-2.0).
import {
  GrainGradientShapes,
  ShaderFitOptions,
  ShaderMount,
  WarpPatterns,
  defaultObjectSizing,
  defaultPatternSizing,
  getShaderColorFromString,
  getShaderNoiseTexture,
  grainGradientFragmentShader,
  meshGradientFragmentShader,
  warpFragmentShader,
  type ShaderMountUniforms,
  type ShaderSizingParams,
} from '@paper-design/shaders';
import { LIVE_PRESETS, type LivePreset } from '@/core/page/style';

export interface MountOptions {
  /** 0 stops the loop: one frame is drawn. */
  speed: number;
  /** The animation time to start from, in ms (a fixed one gives the same still each time). */
  frame: number;
  maxPixelCount: number;
  minPixelRatio: number;
  /** Keep the drawing buffer, so the canvas can be read back (still frames). */
  preserve?: boolean;
}

/** What ShaderCanvas drives. */
export interface LiveMount {
  setSpeed(speed: number): void;
  setMaxPixelCount(count: number): void;
  dispose(): void;
}

let noise: Promise<HTMLImageElement> | null = null;

/** Paper's 128 px noise texture (a data: PNG), decoded once: a texture must be loaded to bind. */
function noiseTexture(): Promise<HTMLImageElement> {
  noise ??= (async () => {
    const img = getShaderNoiseTexture()!;
    await img.decode();
    return img;
  })();
  return noise;
}

function sizing(base: Required<ShaderSizingParams>, over: Record<string, number>) {
  const s = { ...base, ...over };
  return {
    u_fit: ShaderFitOptions[s.fit],
    u_scale: s.scale,
    u_rotation: s.rotation,
    u_originX: s.originX,
    u_originY: s.originY,
    u_offsetX: s.offsetX,
    u_offsetY: s.offsetY,
    u_worldWidth: s.worldWidth,
    u_worldHeight: s.worldHeight,
  };
}

const colors = (list: string[]) => list.map((c) => getShaderColorFromString(c));

async function program(p: LivePreset): Promise<{ shader: string; uniforms: ShaderMountUniforms }> {
  const q = p.params ?? {};
  const scale: Record<string, number> = q.scale !== undefined ? { scale: q.scale } : {};
  switch (p.shader) {
    case 'mesh':
      return {
        shader: meshGradientFragmentShader,
        uniforms: {
          u_colors: colors(p.colors),
          u_colorsCount: p.colors.length,
          u_distortion: q.distortion ?? 0.8,
          u_swirl: q.swirl ?? 0.1,
          u_grainMixer: q.grainMixer ?? 0,
          u_grainOverlay: q.grainOverlay ?? 0,
          ...sizing(defaultObjectSizing, scale),
        },
      };
    case 'grain':
      return {
        shader: grainGradientFragmentShader,
        uniforms: {
          u_colorBack: getShaderColorFromString(p.colorBack ?? p.colors[0]),
          u_colors: colors(p.colors),
          u_colorsCount: p.colors.length,
          u_softness: q.softness ?? 0.7,
          u_intensity: q.intensity ?? 0.15,
          u_noise: q.noise ?? 0.2,
          u_shape: GrainGradientShapes[p.shape ?? 'wave'],
          u_noiseTexture: await noiseTexture(),
          ...sizing(p.shape === 'ripple' ? defaultObjectSizing : defaultPatternSizing, scale),
        },
      };
    case 'warp':
      return {
        shader: warpFragmentShader,
        uniforms: {
          u_colors: colors(p.colors),
          u_colorsCount: p.colors.length,
          u_proportion: q.proportion ?? 0.45,
          u_softness: q.softness ?? 1,
          u_shape: WarpPatterns.checks,
          u_shapeScale: q.shapeScale ?? 0.1,
          u_distortion: q.distortion ?? 0.25,
          u_swirl: q.swirl ?? 0.8,
          u_swirlIterations: q.swirlIterations ?? 10,
          u_noiseTexture: await noiseTexture(),
          ...sizing(defaultPatternSizing, scale),
        },
      };
  }
}

/**
 * Mounts live preset `id` into `el` (Paper adds its canvas as the first child). Throws when the
 * preset is unknown or WebGL2 is missing (ShaderMount's constructor throws synchronously here, so
 * the caller catches it; Paper's React wrapper would throw it in an async step instead).
 */
export async function mountPreset(
  el: HTMLElement,
  id: string,
  opts: MountOptions,
): Promise<LiveMount> {
  const preset = LIVE_PRESETS[id];
  if (!preset) throw new Error(`no live preset ${id}`);
  const { shader, uniforms } = await program(preset);
  const mount = new ShaderMount(
    el,
    shader,
    uniforms,
    { premultipliedAlpha: false, preserveDrawingBuffer: opts.preserve ?? false },
    opts.speed,
    opts.frame,
    opts.minPixelRatio,
    opts.maxPixelCount,
  );
  return mount;
}

const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

/**
 * One frame of live preset `id` at `w` × `h` CSS px (pixel ratio ≤ 2, at most 0.4 MP), as a
 * data: URL. Drawn by a mount of its own, off screen, which is disposed straight after.
 */
export async function snapshot(id: string, w: number, h: number, at: number): Promise<string> {
  const el = document.createElement('div');
  el.setAttribute('aria-hidden', 'true');
  Object.assign(el.style, {
    position: 'fixed',
    left: '-10000px',
    top: '0',
    width: `${w}px`,
    height: `${h}px`,
    pointerEvents: 'none',
    visibility: 'hidden',
  });
  document.body.appendChild(el);
  let mount: ShaderMount | null = null;
  try {
    const ratio = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    mount = (await mountPreset(el, id, {
      speed: 0,
      frame: at,
      minPixelRatio: ratio,
      maxPixelCount: Math.min(400_000, Math.round(w * h * ratio * ratio)),
      preserve: true,
    })) as ShaderMount;
    // The canvas takes its size when the resize observer first reports; then draw the frame.
    for (let i = 0; i < 8 && mount.canvasElement.width === 0; i++) await frame();
    mount.setFrame(at);
    const canvas = mount.canvasElement;
    const webp = canvas.toDataURL('image/webp', 0.9);
    return webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/png');
  } finally {
    mount?.dispose();
    el.remove();
  }
}
