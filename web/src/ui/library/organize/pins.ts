// Where Pin is offered (WP-10.37, feedback B4: "pin + favorite is a bit redundant. remove pin from
// all feed, should be in collections only"). Home, the type views, tags and search offer Favorite
// only; a collection page offers Pin too and shows its pinned items above it. The pins stay data
// (`items.pin_key`, the same on every device): a pin made on Home before keeps its order.
import { createContext, useContext } from 'react';

/** True inside a collection page: Pin, Unpin and the pin mark show. */
export const PinsContext = createContext(false);

export function usePins(): boolean {
  return useContext(PinsContext);
}
