// A collection row's wash (R-49): the collection's look as WP-10.27's ThemeSurface draws it,
// fading in from the left: full (0.5 light, 0.55 dark) while the row is selected, a hint (0.16)
// while an unselected row is hovered, and full strength while dragged cards hover it (R-28).
import { ThemeSurface } from '@/ui/look/ThemeSurface';
import type { ShellLook } from './looks';

export function RowWash({
  look,
  selected,
  over = false,
}: {
  look: ShellLook;
  selected: boolean;
  over?: boolean;
}) {
  const strength = over ? 'drop' : selected ? 'full' : 'hint';
  return (
    <span
      className="sb-wash"
      data-selected={selected || undefined}
      data-over={over || undefined}
      data-row-wash
      aria-hidden
    >
      {look.look ? (
        <ThemeSurface look={look.look} variant="row" strength={strength} />
      ) : (
        <span className="sb-wash-css" style={{ background: look.washCss }} />
      )}
    </span>
  );
}
