// Panels and dialogs of the library window that several parts open.
import { createContext, useContext } from 'react';

export interface UiState {
  openSettings(): void;
  openSignOut(): void;
  openAttention(): void;
  openItem(id: string): void;
  /** Asks before an action that cannot be undone. */
  confirm(options: {
    title: string;
    body: string;
    action: string;
    danger?: boolean;
  }): Promise<boolean>;
}

export const UiContext = createContext<UiState | null>(null);

export function useUi(): UiState {
  const ui = useContext(UiContext);
  if (!ui) throw new Error('useUi outside the library');
  return ui;
}
