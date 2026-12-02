// The Lucide glyphs a collection icon can be. The default and keyword glyphs (identity_props
// KEYWORD_GLYPHS) and a few common ones are imported one by one, so the sidebar draws them at
// once without the whole set. Any other name loads through lucide-react's per-icon dynamic
// imports: the name map itself is a lazy chunk, and each icon a chunk of its own, fetched the
// first time it shows. An unknown name resolves null (the icon then shows its monogram).
import {
  Amphora,
  Armchair,
  Baby,
  Bath,
  BedDouble,
  Bike,
  BookOpen,
  Bookmark,
  Box,
  Briefcase,
  Building2,
  Cake,
  Camera,
  Car,
  ChefHat,
  Clapperboard,
  Coffee,
  Disc3,
  Dumbbell,
  Flower2,
  Folder,
  Footprints,
  Frame,
  Gamepad2,
  Gavel,
  Gem,
  Gift,
  Hammer,
  Heart,
  HeartPulse,
  House,
  Image,
  Lamp,
  Laptop,
  LayoutGrid,
  Lightbulb,
  MapPin,
  Mountain,
  Music,
  NotebookPen,
  Palette,
  PawPrint,
  Plane,
  Shirt,
  ShoppingBag,
  Sofa,
  Sparkles,
  Sprout,
  Star,
  Tent,
  ToyBrick,
  TreePalm,
  Trophy,
  Utensils,
  Watch,
  Wine,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useState } from 'react';

/** Drawn without a lazy load: every keyword glyph, and a few common picks. */
export const STATIC_GLYPHS: Readonly<Record<string, LucideIcon>> = {
  amphora: Amphora,
  armchair: Armchair,
  baby: Baby,
  bath: Bath,
  'bed-double': BedDouble,
  bike: Bike,
  'book-open': BookOpen,
  bookmark: Bookmark,
  box: Box,
  briefcase: Briefcase,
  'building-2': Building2,
  cake: Cake,
  camera: Camera,
  car: Car,
  'chef-hat': ChefHat,
  clapperboard: Clapperboard,
  coffee: Coffee,
  'disc-3': Disc3,
  dumbbell: Dumbbell,
  'flower-2': Flower2,
  folder: Folder,
  footprints: Footprints,
  frame: Frame,
  'gamepad-2': Gamepad2,
  gavel: Gavel,
  gem: Gem,
  gift: Gift,
  hammer: Hammer,
  heart: Heart,
  'heart-pulse': HeartPulse,
  house: House,
  image: Image,
  lamp: Lamp,
  laptop: Laptop,
  'layout-grid': LayoutGrid,
  lightbulb: Lightbulb,
  'map-pin': MapPin,
  mountain: Mountain,
  music: Music,
  'notebook-pen': NotebookPen,
  palette: Palette,
  'paw-print': PawPrint,
  plane: Plane,
  shirt: Shirt,
  'shopping-bag': ShoppingBag,
  sofa: Sofa,
  sparkles: Sparkles,
  sprout: Sprout,
  star: Star,
  tent: Tent,
  'toy-brick': ToyBrick,
  'tree-palm': TreePalm,
  trophy: Trophy,
  utensils: Utensils,
  watch: Watch,
  wine: Wine,
};

type Imports = Record<string, () => Promise<{ default: LucideIcon }>>;

// A failed load (the network dropped, or a deploy removed the old chunks) is forgotten, so the
// next call tries again; only a name the loaded set does not have is cached as unknown.
let imports: Promise<Imports> | null = null;
const loadImports = () =>
  (imports ??= import('lucide-react/dynamicIconImports')
    .then((m) => m.default as unknown as Imports)
    .catch((e: unknown) => {
      imports = null;
      throw e;
    }));
const cache = new Map<string, LucideIcon | null>();
const pending = new Map<string, Promise<LucideIcon | null>>();

/** The glyph if it can be drawn now; null if it is unknown; undefined while not loaded yet. */
export function glyphNow(name: string): LucideIcon | null | undefined {
  return Object.hasOwn(STATIC_GLYPHS, name) ? STATIC_GLYPHS[name] : cache.get(name);
}

/** Loads a glyph by its Lucide (kebab-case) name; null when Lucide has none by that name (or the
 *  load failed, which is not remembered). */
export function loadGlyph(name: string): Promise<LucideIcon | null> {
  const now = glyphNow(name);
  if (now !== undefined) return Promise.resolve(now);
  let p = pending.get(name);
  if (!p) {
    p = loadImports()
      .then((all) => (Object.hasOwn(all, name) ? all[name]().then((m) => m.default) : null))
      .then(
        (icon) => {
          cache.set(name, icon);
          return icon;
        },
        // Not cached: the monogram shows for now, and a later call loads it again.
        () => null,
      )
      .finally(() => pending.delete(name));
    pending.set(name, p);
  }
  return p;
}

/** Every Lucide glyph name (for the picker's full set), loaded lazily. */
export async function glyphNames(): Promise<string[]> {
  return Object.keys(await loadImports());
}

/** The glyph to draw: the static one at once, a lazy one once loaded; null until then or if
 *  unknown (the caller shows the monogram). */
export function useGlyph(name: string | null | undefined): LucideIcon | null {
  const [, bump] = useState(0);
  const now = name ? glyphNow(name) : null;
  useEffect(() => {
    if (!name || glyphNow(name) !== undefined) return;
    let live = true;
    void loadGlyph(name).then(() => live && bump((n) => n + 1));
    return () => {
      live = false;
    };
  }, [name]);
  return now ?? null;
}
