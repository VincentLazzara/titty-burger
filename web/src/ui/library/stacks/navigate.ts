// The stack tile and sheet change the address from wherever they sit, without holding a route of
// their own: the patch applies to the address as it is now, not to a route a component read
// earlier. Every useRoute() hears the hashchange (route.ts keeps one route for the app).
import { formatRoute, parseRoute, type Route } from '@/ui/route';

/** Goes to the current address with `patch` applied (a new history entry). */
export function routeTo(patch: Partial<Route>): void {
  const next = formatRoute({ ...parseRoute(location.hash), ...patch });
  if (next !== location.hash) location.hash = next;
}
