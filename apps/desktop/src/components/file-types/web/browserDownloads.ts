import i18n from '@/i18n';
import { useToastStore } from '@/store/toastStore';
import { create } from 'zustand';
import { listen } from '@tauri-apps/api/event';

type DownloadEvent = { label: string; url: string } & ({ name: string } | { success: boolean });
interface Download {
  name: string;
  pending?: string;
  success?: boolean;
}

// Only retain the request URL while matching a running download to its completion.
// WebKit doesn't return a path on completion. Avoid persisting signed download links.
export const useDownloads = create<{ items: Download[] }>(() => ({ items: [] }));

export function recordDownload(event: DownloadEvent) {
  const key = event.label + ':' + event.url;
  useDownloads.setState(({ items }) => {
    if ('name' in event) {
      return { items: [{ name: event.name, pending: key }, ...items].slice(0, 100) };
    }
    const index = items.map(item => item.pending).lastIndexOf(key);
    if (index < 0) return { items };
    return { items: items.map((item, i) => i === index ? { name: item.name, success: event.success } : item) };
  });
}

export function bindDownloads() {
  const listening = listen<DownloadEvent>('webview://download', event => recordDownload(event.payload))
    .catch(error => { console.warn('Download events unavailable', error); return undefined; });
  return () => { void listening.then(unlisten => unlisten?.()); };
}

export async function openDownloadsFolder() {
  try {
    const { downloadDir } = await import('@tauri-apps/api/path');
    const { openPath } = await import('@tauri-apps/plugin-opener');
    await openPath(await downloadDir());
  } catch {
    useToastStore.getState().push(i18n.t('browser:folderFailed'));
  }
}
