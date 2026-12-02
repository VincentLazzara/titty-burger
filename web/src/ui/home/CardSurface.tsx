// The theme surface behind a Home collection card without a cover (R-50): the collection's
// backdrop as WP-10.27's ThemeSurface draws it (C10), live only while the card is hovered (R-44).
import { ThemeSurface } from '@/ui/look/ThemeSurface';
import type { ShellLook } from './looks';

export function CardSurface({ look, live }: { look: ShellLook; live: boolean }) {
  if (look.look)
    return (
      <ThemeSurface look={look.look} variant="card" live={live} className="home-card-surface" />
    );
  return <span className="home-card-surface" style={{ background: look.washCss }} aria-hidden />;
}
