import { emit, listen } from '@tauri-apps/api/event';
import { PERSIST_KEYS_TRANSLATION, useTranslationStore } from '@/store/translationStore';
import type { PetMenuActionPayload } from './PetContextMenu';

interface MainResult {
  requestId: string;
  opened: boolean;
}

/** An emit completing only confirms delivery to Tauri. Keep the popup alive
 * until the main window confirms navigation and focus for this request. */
export async function openPopupInMain(extensionId: string, pageId?: string): Promise<boolean> {
  const requestId = crypto.randomUUID();
  let resolve!: (opened: boolean) => void;
  const result = new Promise<boolean>((done) => { resolve = done; });
  const unlisten = await listen<MainResult>('pet://extension-main-result', ({ payload }) => {
    if (payload.requestId === requestId) resolve(payload.opened);
  });
  const timeout = window.setTimeout(() => resolve(false), 5000);
  try {
    if (extensionId === 'builtin:translation') {
      // Deliver the latest keystroke before the normal debounced broadcast.
      const state = useTranslationStore.getState();
      await emit('pet://settings-updated', Object.fromEntries(
        PERSIST_KEYS_TRANSLATION.map((key) => [key, state[key]]),
      ));
    }
    await emit<PetMenuActionPayload>('pet://menu-action', {
      action: 'open-extension-tool', target: 'main', extensionId, pageId, requestId,
    });
    return await result;
  } finally {
    window.clearTimeout(timeout);
    unlisten();
  }
}
