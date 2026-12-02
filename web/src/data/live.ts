// React over Dexie liveQuery: a value that follows the account database. Reads must use only
// Dexie calls, so liveQuery can see what they touched.
import { liveQuery } from 'dexie';
import { useEffect, useState, type DependencyList } from 'react';

export function useLive<T>(query: () => Promise<T>, deps: DependencyList, initial: T): T {
  const [value, setValue] = useState<T>(initial);
  useEffect(() => {
    const sub = liveQuery(query).subscribe({
      next: setValue,
      error: (e) => console.warn('liveQuery', e),
    });
    return () => sub.unsubscribe();
  }, deps);
  return value;
}
