// From the opensourceui.in FilmStrip install guide (MIT, © 2026 Bidyut Kundu; web/THIRD_PARTY_NOTICES.md).
import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
