import { useEffect, useRef } from 'react';
import { isTauri } from '@/utils/platform';

/**
 * Temporarily hide the always-on-top pet OS window while a fullscreen
 * surface is up (the read-only presentation deck AND the live fullscreen
 * editor share this, PRD §13.2). Restore via the Rust `show_pet_if_hidden`
 * command (idempotent NSPanel show) on unmount — JS hide()/show() never
 * touch the tray or the pet-enabled preference, so the user's setting is
 * preserved. Extracted from PresentationOverlay so both fullscreen modes
 * behave identically.
 *
 * `enabled` gates the hide: the deck passes nothing (mounted == presenting),
 * the live EditorPane passes its `fullscreen` prop — the pane itself mounts
 * for EVERY editor tab (all file types, all editing modes), so an ungated
 * call would hide the pet during ordinary editing (isTauri() is always true
 * in the desktop build, the effect is not a no-op).
 *
 * The hide is async (dynamic import + isVisible round trip), so it can land
 * AFTER the effect was torn down (enabled flip, StrictMode double-mount,
 * quick unmount). A ref-shared {runs, hidden} bookkeeping keeps every
 * interleaving correct:
 *  - a late hide with zero remaining runs restores immediately (the pet
 *    must not stay hidden with nobody left to restore it);
 *  - a late hide with a newer active run just stays hidden (that run owns
 *    the pet now — e.g. StrictMode remount).
 */
export function usePresentationPetHide(enabled: boolean = true) {
  const stateRef = useRef({ runs: 0, hidden: false });
  useEffect(() => {
    if (!enabled || !isTauri()) return;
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
  }, [enabled]);
}
