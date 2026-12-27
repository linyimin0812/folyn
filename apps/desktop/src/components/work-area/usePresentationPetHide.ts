import { useEffect, useRef } from 'react';
import { isTauri } from '@/utils/platform';

/**
 * Hide the pet window while the presentation deck is mounted and restore it on exit.
 * The hide is async (dynamic import + isVisible round trip), so it can land
 * AFTER the effect was torn down (StrictMode double-mount,
 * quick unmount). A ref-shared {runs, hidden} bookkeeping keeps every
 * interleaving correct:
 *  - a late hide with zero remaining runs restores immediately (the pet
 *    must not stay hidden with nobody left to restore it);
 *  - a late hide with a newer active run just stays hidden (that run owns
 *    the pet now — e.g. StrictMode remount).
 */
export function usePresentationPetHide() {
  const stateRef = useRef({ runs: 0, hidden: false });
  useEffect(() => {
    if (!isTauri()) return;
    const state = stateRef.current;
    state.runs += 1;

    const showPet = () => {
      state.hidden = false;
      import('@tauri-apps/api/core')
        .then(({ invoke }) => invoke('show_pet_if_hidden').catch(() => {}))
        .catch(() => {});
    };

    (async () => {
      try {
        const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
        const pet = await WebviewWindow.getByLabel('pet');
        if (!pet || !(await pet.isVisible())) return;
        await pet.hide();
        state.hidden = true;
        // Late landing: nobody is left to restore the pet — do it now.
        if (state.runs === 0) showPet();
      } catch {
        // non-fatal: pet window absent
      }
    })();

    return () => {
      state.runs -= 1;
      if (state.runs === 0 && state.hidden) showPet();
    };
  }, []);
}
