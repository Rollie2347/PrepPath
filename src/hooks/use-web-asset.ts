import { Asset } from 'expo-asset';
import { useEffect, useState } from 'react';

const cache = new Map<number, string>();

/** Local URI of a bundled HTML page (assets/web), resolved once per app session. */
export function useWebAsset(module: number): string | null {
  const [uri, setUri] = useState(() => cache.get(module) ?? null);
  useEffect(() => {
    if (uri) return;
    let live = true;
    Asset.fromModule(module)
      .downloadAsync()
      .then((a) => {
        const u = a.localUri ?? a.uri;
        cache.set(module, u);
        if (live) setUri(u);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [module, uri]);
  return uri;
}
