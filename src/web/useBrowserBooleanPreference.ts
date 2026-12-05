import { useEffect, useState } from 'react';

function readPreference(key: string, fallback: boolean) {
  try {
    const stored = localStorage.getItem(key);
    return stored === 'true' || stored === 'false' ? stored === 'true' : fallback;
  } catch { return fallback; }
}

export function useBrowserBooleanPreference(key: string, fallback: boolean) {
  const [value, setValue] = useState(() => readPreference(key, fallback));
  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key === key || event.key === null) setValue(readPreference(key, fallback));
    }
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [key, fallback]);

  function save(next: boolean) {
    setValue(next);
    try { localStorage.setItem(key, String(next)); } catch { /* Keep the choice in this tab. */ }
  }
  return [value, save] as const;
}
