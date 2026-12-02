// The icon of any collection, without a hook per collection: the sidebar's guide lines take each
// ancestor's colour, a closed parent previews its children's icons, and the rail's flyout lists a
// parent's children. Same rule as useCollectionIcon (ui/look/CollectionIcon.tsx): the stored icon
// or the one the name suggests, in its colours or the look's accent.
import { useCallback, useContext } from 'react';
import { resolveIcon, type ResolvedIcon } from '@/core/page/identity_props';
import { useApp } from '@/ui/app/context';
import { fallbackLook } from '@/ui/home/looks';
import { LooksContext, shellLook } from '@/ui/home/useShellLook';

export function useIconResolver(): (id: string, name: string) => ResolvedIcon {
  const { prefs } = useApp();
  const looks = useContext(LooksContext);
  return useCallback(
    (id: string, name: string) => {
      const look = looks?.get(id);
      const shell = look ? shellLook(look) : fallbackLook(prefs, id, name);
      return resolveIcon(shell.icon, name, shell.accent);
    },
    [looks, prefs],
  );
}
