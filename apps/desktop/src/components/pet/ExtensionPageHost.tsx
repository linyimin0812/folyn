/**
 * Full-page extension host for the pet-style popup (`extension-tool-panel`).
 *
 * Pet-panel search used to fall back to the main window for page-contributing
 * extensions (`contributes.pages[]`, e.g. 数据库), which switched the user into
 * the host app. This host activates the requested extension inside the popup
 * realm and renders its page there — the same floating pet-style popup used by
 * extension tools, with the whole feature inside.
 *
 * The popup realm is a separate JS realm: it registers the extension host
 * loaders/capabilities itself (`registerBuiltinExtensionHost`) and installs +
 * activates only the target trusted extension (so unrelated extensions' side
 * effects do not run in the popup realm). Page contributions then register
 * into this realm's `extensionPageStore`, and the matching page component
 * mounts.
 */

import { useEffect, useState, type ComponentType } from 'react';
import { extensionHost } from '@folyn/extension-host';
import { registerBuiltinExtensionHost } from '@/services/extension-host/registerBuiltinExtensionHost';
import { useVisiblePages } from '@/store/extensionPageStore';
import { useNavStore } from '@/store/navStore';

/** Boot the extension host once per popup webview (React StrictMode mounts
 *  effects twice; registering loaders/hooks twice is unnecessary). */
let popupRuntimeBooted = false;
function ensurePopupExtensionRuntime(): void {
  if (popupRuntimeBooted) return;
  popupRuntimeBooted = true;
  registerBuiltinExtensionHost();
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

async function readInstalledManifest(extensionId: string): Promise<Record<string, unknown>> {
  const { homeDir, join } = await import('@tauri-apps/api/path');
  const { readTextFile } = await import('@tauri-apps/plugin-fs');
  const home = await homeDir();
  const manifestPath = await join(home, '.folyn', 'extensions', extensionId, 'manifest.json');
  return JSON.parse(await readTextFile(manifestPath)) as Record<string, unknown>;
}

/**
 * Install + activate only the page extension this popup needs. Mirrors the
 * main window's hydration rules: disabled extensions are refused, trusted
 * extensions must already be approved (TOFU gate), and install is skipped when
 * this realm already holds the record (switching pages/reopening the popup).
 */
async function activatePopupPageExtension(extensionId: string): Promise<void> {
  const { invoke } = await import('@tauri-apps/api/core');
  const entries = await invoke<Array<{
    id: string;
    tier: string;
    trusted: boolean;
    enabled: boolean;
  }>>('list_extensions');
  const entry = entries.find((candidate) => candidate.id === extensionId);
  if (!entry) throw new Error('扩展未安装或已被移除');
  if (entry.enabled === false) throw new Error('扩展已停用，请在设置中启用');
  if (entry.tier !== 'trusted' || !entry.trusted) {
    throw new Error('扩展尚未完成信任授权');
  }
  const manifest = await readInstalledManifest(extensionId);
  if (!extensionHost.get(extensionId)) {
    await extensionHost.install(manifest as never);
  }
  await extensionHost.activate(extensionId);
}

interface ExtensionPageHostProps {
  extensionId: string;
  /** Full nav id, e.g. `ext:folyn-database.database`. */
  pageId: string;
  title: string;
  onClose: () => void;
}

export function ExtensionPageHost({
  extensionId,
  pageId,
  title,
  onClose,
}: ExtensionPageHostProps) {
  const pages = useVisiblePages();
  const entry = pages.find((page) => page.id === pageId);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setStatus('loading');
    setError('');
    ensurePopupExtensionRuntime();
    activatePopupPageExtension(extensionId)
      .then(() => {
        if (!cancelled) setStatus('ready');
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        setStatus('error');
        setError(messageOf(cause));
      });
    return () => {
      cancelled = true;
    };
  }, [extensionId]);

  useEffect(() => {
    if (entry) {
      // Keep the same nav-store contract the main shell uses for extension
      // pages (some pages read currentPage / history).
      useNavStore.getState().setCurrentPage(pageId);
    }
  }, [entry, pageId]);

  if (entry && status !== 'error') {
    const Page = entry.component as ComponentType;
    return (
      <div className="ext-tool-page" data-extension-page={pageId}>
        <Page />
      </div>
    );
  }

  const label = title || extensionId;
  const failed = status === 'error' || status === 'ready';
  return (
    <div
      className="ext-tool-page ext-tool-page-state"
      role={failed ? 'alert' : 'status'}
    >
      {failed ? (
        <>
          <div className="ext-tool-page-title">无法在弹窗中打开「{label}」</div>
          <div className="ext-tool-page-detail">
            {error || '该扩展没有注册对应的页面，可能已停用或需要重新安装。'}
          </div>
          <button type="button" className="ext-tool-page-btn" onClick={onClose}>
            关闭
          </button>
        </>
      ) : (
        <div className="ext-tool-page-title">正在打开「{label}」…</div>
      )}
    </div>
  );
}
