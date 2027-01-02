/** The home root's name, for a page of another root that says where something is set: what this phone last saw, then the tree's word. */
import { useEffect, useState } from 'react';
import { HOME_ROOT_KEY } from '@/components/roots-sheet';

export function useHomeName(): string {
  const [name, setName] = useState('');
  useEffect(() => {
    try {
      setName(localStorage.getItem(HOME_ROOT_KEY) || '');
    } catch {
      /* private mode */
    }
    fetch('/api/roots', { cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<{ home?: { name?: string } }>) : null))
      .then((t) => {
        if (t?.home?.name) setName(t.home.name);
      })
      .catch(() => {});
  }, []);
  return name;
}
