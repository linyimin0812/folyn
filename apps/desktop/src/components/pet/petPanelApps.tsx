import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { AppWindow } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { PET_APP_ID_PREFIX, usePetStore } from '@/store/petStore';
import { isTauri } from '@/utils/platform';

export interface PetApplication {
  name: string;
  path: string;
}

const EMPTY_APPS: PetApplication[] = [];

/** The native catalog authorizes icons and launches. Populate it even before
 *  the first search when the saved launcher history contains applications. */
export function usePetPanelApps(query: string | null, isVisible: boolean, onDone: () => void) {
  const { t } = useTranslation();
  const hasRecentApps = usePetStore((s) =>
    s.recentExtensionIds.some((id) => id.startsWith(PET_APP_ID_PREFIX)),
  );
  const [apps, setApps] = useState<PetApplication[]>();
  const searching = !!query && !query.startsWith('/');
  const loadCatalog = searching || (hasRecentApps && !apps);
  useEffect(() => {
    if (!isTauri() || !loadCatalog) return;
    let cancelled = false;
    invoke<PetApplication[]>('pet_list_apps').then((list) => {
      if (!cancelled && list) setApps(list);
    }).catch((error) => {
      if (!cancelled) setApps([]);
      console.warn('Application search unavailable', error);
    });
    return () => { cancelled = true; };
  }, [loadCatalog]);

  const [appError, setAppError] = useState<string>();
  const appRequest = useRef(0);
  useEffect(() => {
    setAppError(undefined);
    return () => { appRequest.current++; };
  }, [query, isVisible]);

  const openApp = useCallback(async (path: string) => {
    if (!isTauri()) return;
    const request = ++appRequest.current;
    try {
      await invoke('pet_open_app', { path });
    } catch {
      if (request === appRequest.current) setAppError(t('pet:search.appOpenFailed'));
      return;
    }
    // A slow launch still counts, but must not dismiss a new search.
    usePetStore.getState().recordRecentTool(PET_APP_ID_PREFIX + path);
    if (request === appRequest.current) onDone();
  }, [onDone, t]);

  return { apps: apps ?? EMPTY_APPS, openApp, appError };
}

export function ApplicationIcon({ path, size = 24 }: { path: string; size?: number }) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    let cancelled = false;
    if (!isTauri()) return;
    invoke<string | null>('pet_app_icon', { path }).then((icon) => {
      if (!cancelled && icon) setSrc(icon);
    }).catch(() => { /* Keep the generic icon if the system has none. */ });
    return () => { cancelled = true; };
  }, [path]);

  return src
    ? <img src={src} alt="" draggable={false} width={size} height={size} className="shrink-0 object-contain" onError={() => setSrc(undefined)} />
    : <AppWindow size={size} className="pet-panel-search-item-glyph" />;
}
