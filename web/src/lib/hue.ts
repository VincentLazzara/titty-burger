// A steady color for a name (WP-10.9): tags and collections without a chosen accent get one of a
// few inks, picked by the name, so the same name has the same color everywhere.
const INKS = [
  '#4f86f0',
  '#e9709b',
  '#3fb3a0',
  '#e3a72f',
  '#8b7cf6',
  '#ec6a3c',
  '#4fae68',
  '#7a8494',
];

export function inkFor(name: string): string {
  let h = 2166136261;
  for (const c of name.toLowerCase()) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return INKS[h % INKS.length];
}
