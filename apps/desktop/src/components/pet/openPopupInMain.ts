import { emit, listen } from '@tauri-apps/api/event';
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
    await emit<PetMenuActionPayload>('pet://menu-action', {
      action: 'open-extension-tool', target: 'main', extensionId, pageId, requestId,
    });
    return await result;
  } finally {
    window.clearTimeout(timeout);
    unlisten();
  }
}
