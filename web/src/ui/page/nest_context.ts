// What a parent page's cards read (ADR-0018 §3, §5): the links on show, the read-down sections and
// each card's home tag. Its own module, so the cards and the page read it without an import cycle.
import { createContext, useContext } from 'react';
import type { PageController, Section } from './controller';

export interface NestValue {
  links: PageController['links'];
  sections: Section[];
  homes: PageController['homes'];
}

const NONE: NestValue = { links: new Map(), sections: [], homes: new Map() };
export const NestContext = createContext<NestValue>(NONE);
export const useNest = () => useContext(NestContext);
