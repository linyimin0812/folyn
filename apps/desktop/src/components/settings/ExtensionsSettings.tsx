/**
 * Extensions settings tab — the consent / permissions / lifecycle UI for folyn's
 * microkernel (PR4).
 *
 * Surfaces:
 *  - "Install from folder…" button: native folder dialog (`open({directory:true})`)
 *    then `install_extension(id, sourcePath)`. Dev/debug path — unpacked folder.
 *  - "Install from .zip…" button: native file dialog
 *    (`open({filters:[{extensions:['zip']}]})`) then
 *    `install_extension_zip(id, zipPath)`. Main distribution path — compiled-only
 *    archive; the Rust side filters source/lockfiles/configs out of the zip.
 *  - List of installed extensions (from `useExtensionStore.rows`): id, name,
 *    version, tier, state, permissions summary.
 *  - Per-extension actions: Approve (trusted tier only — opens the consent
 *    modal), Activate/Deactivate, Uninstall.
 *  - Consent modal: lists declared permissions + the design-reality warning
 *    that trusted = full power. On confirm → `approve_extension`. On cancel →
 *    leave unapproved (the extension stays installed but inactive).
 *
 * State ownership (see state-management.md): this component is stateless
 * beyond local UI affordances (folder dialog open). All extension state lives in
 * `useExtensionStore`; this component subscribes via granular selectors. The
 * store refreshes itself after each action; App.tsx's lifecycle-event
 * listeners also call `refresh()` so the tab stays live even when the change
 * originates elsewhere (e.g. another window, or a future CLI install path).
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Trash2, TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import i18n from '@/i18n';
import { isTauri } from '@/utils/platform';
import { useExtensionStore, type ExtensionRow, type CatalogEntry, pickCatalogText } from '@/store/extensionStore';
import { useAppearanceStore } from '@/store/appearanceStore';
import { ContainersSettings } from '@/components/settings/ContainersSettings';
import { Toggle } from '@/components/settings/primitives';
import { ThemeIcon, hasIcon } from '@/components/icons/ThemeIcon';

/** State badge color per runtime state. */
function stateBadgeClass(state: ExtensionRow['state']): string {
  switch (state) {
    case 'active':
      return 'bg-green-500/15 text-green-600 dark:text-green-400 border-green-500/30';
    case 'inactive':
      return 'bg-surf2 text-t2 border-brd2';
    case 'failed':
      return 'bg-[color-mix(in_srgb,var(--red)_15%,transparent)] text-[var(--red)] border-[color-mix(in_srgb,var(--red)_30%,transparent)]';
    default:
      return 'bg-accdim text-acc border-acc/30';
  }
}

function stateLabel(state: ExtensionRow['state']): string {
  switch (state) {
    case 'active':
      return i18n.t('settings:extensions.state.active');
    case 'inactive':
      return i18n.t('settings:extensions.state.inactive');
    case 'failed':
      return i18n.t('settings:extensions.state.failed');
    default:
      return i18n.t('settings:extensions.state.installed');
  }
}

function tierLabel(tier: ExtensionRow['entry']['tier']): string {
  return i18n.t(tier === 'trusted' ? 'settings:extensions.tier.trusted' : 'settings:extensions.tier.sandbox');
}

/** Render a extension's manifest icon at a fixed 20×20 slot. Inline SVG is
 * rendered as a data-URI <img> — empirically reliable in the Tauri webview,
 * where dangerouslySetInnerHTML-injected SVG fails to paint. Because an
 * <img>-loaded SVG is an isolated document (currentColor / CSS vars don't
 * resolve inside it), currentColor references are substituted with the
 * theme's actual --t2 value before encoding, so stroke/fill="currentColor"
 * icons keep a visible, theme-appropriate color. A host ThemeIcon name
 * (e.g. "folder") is rendered via ThemeIcon; emoji/short text is rendered
 * as text; absent icon falls back to the first letter of the extension name.
 *
 * `bare` drops the boxed chrome (rounded surf2 fill + border) and scales the
 * text-based fallbacks up for the requested size — used by the pet-panel's
 * 34px launcher tiles, which supply their own icon slot. */
export function ExtensionIcon({ icon, iconDark, name, size = 20, bare = false }: { icon: string | undefined; iconDark?: string; name: string; size?: number; bare?: boolean }) {
  // Subscribed so --t2 is re-resolved (and the data URI rebuilt) on theme change.
  const theme = useAppearanceStore((s) => s.theme);
  // `bare` drops the 20px box chrome (surf2 fill + border) for callers that
  // supply their own container — the pet-panel's 34px launcher tiles
  // (PetPanelToolTile) paint a borderless, rounded icon slot, so the boxed
  // look would double up as a small chip inside it.
  const boxCls = bare
    ? 'shrink-0 inline-flex items-center justify-center overflow-hidden'
    : 'shrink-0 inline-flex items-center justify-center rounded bg-surf2 border border-brd2 text-t2 overflow-hidden';

  // Pick the dark SVG text when a dark variant is provided AND the resolved
  // theme is dark. `theme` from the store covers user-toggled light/dark;
  // `dataset.theme` covers the 'system' → matchMedia path (set by setTheme).
  const resolvedDark = typeof document !== 'undefined'
    ? document.documentElement.dataset.theme === 'dark'
    : theme === 'dark';
  const effectiveIcon = resolvedDark && iconDark ? iconDark : icon;

  const dataUri = useMemo(() => {
    if (!effectiveIcon) return null;
    // Strip the XML prologue / DOCTYPE that design-tool-exported SVGs often
    // carry — otherwise the startsWith('<svg') check misses and the raw SVG
    // source would end up rendered as text.
    const svgText = effectiveIcon
      .trim()
      .replace(/^<\?xml[^?]*\?>\s*/, '')
      .replace(/^<!DOCTYPE[^>]*>\s*/i, '');
    if (!svgText.startsWith('<svg')) return null;
    const t2 = getComputedStyle(document.documentElement).getPropertyValue('--t2').trim();
    const colored = t2 ? svgText.replace(/currentColor/gi, t2) : svgText;
    return `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(colored)))}`;
    // theme + effectiveIcon in deps: re-resolve --t2 and swap dark/light on theme switch
  }, [effectiveIcon, theme]);

  if (dataUri) {
    return <img src={dataUri} width={size} height={size} className="shrink-0" alt="" />;
  }

  // .svg file path that wasn't inlined by the store (defensive fallback).
  // This shouldn't normally be reached — fetchRows() in the store resolves
  // .svg paths — but serves as a safety net.
  if (effectiveIcon && effectiveIcon.trim().toLowerCase().endsWith('.svg') && !effectiveIcon.trim().startsWith('<svg')) {
    return (
      <span
        className={boxCls}
        style={{ width: size, height: size, fontSize: bare ? Math.round(size * 0.5) : 11, fontWeight: 600, lineHeight: 1 }}
        aria-hidden
      >
        {(name.trim()[0] ?? '?').toUpperCase()}
      </span>
    );
  }

  // Host ThemeIcon name.
  if (icon && hasIcon(icon.trim())) {
    return <ThemeIcon name={icon.trim()} size={size} className={boxCls} />;
  }

  // Emoji or short text (e.g. "👋", "📝", "▦").
  if (icon && icon.trim().length > 0) {
    return (
      <span
        className={boxCls}
        style={{ width: size, height: size, fontSize: bare ? Math.round(size * 0.55) : 12, lineHeight: 1 }}
        aria-hidden
      >
        {icon.trim()}
      </span>
    );
  }

  // First-letter avatar (fallback when no icon is declared).
  return (
    <span
      className={boxCls}
      style={{ width: size, height: size, fontSize: bare ? Math.round(size * 0.5) : 11, fontWeight: 600, lineHeight: 1 }}
      aria-hidden
    >
      {(name.trim()[0] ?? '?').toUpperCase()}
    </span>
  );
}

/** A single extension row with its action buttons. */
function ExtensionRowCard({ row }: { row: ExtensionRow }) {
  const { t } = useTranslation();
  const { entry, state, error, icon, description, builtin, nameKey, descKey } = row;
  const busy = useExtensionStore(useShallow((s) => s.busy));
  const activate = useExtensionStore((s) => s.activate);
  const deactivate = useExtensionStore((s) => s.deactivate);
  const uninstall = useExtensionStore((s) => s.uninstall);
  const openConsent = useExtensionStore((s) => s.openConsent);
  // Built-in rows bind their enable toggle to appearanceStore flags (the
  // source of truth for panel visibility), not to extensionHost.activate. Grab
  // all flag/setter pairs unconditionally — hooks can't be conditional,
  // and these subscriptions are cheap (zustand shallow-equals primitives).
  const enableTranslationPanel = useAppearanceStore((s) => s.enableTranslationPanel);
  const setEnableTranslationPanel = useAppearanceStore((s) => s.setEnableTranslationPanel);
  const enableActivityPanel = useAppearanceStore((s) => s.enableActivityPanel);
  const setEnableActivityPanel = useAppearanceStore((s) => s.setEnableActivityPanel);
  const enableSessionsPanel = useAppearanceStore((s) => s.enableSessionsPanel);
  const setEnableSessionsPanel = useAppearanceStore((s) => s.setEnableSessionsPanel);
  const enableKnowledgePanel = useAppearanceStore((s) => s.enableKnowledgePanel);
  const setEnableKnowledgePanel = useAppearanceStore((s) => s.setEnableKnowledgePanel);
  // Render errors captured by PanelErrorBoundary for this extension's surfaces.
  // A extension that threw during render is isolated (never crashes the host),
  // but surfaced here so the user can see something went wrong + clear it.
  const renderErrors = useExtensionStore((s) => s.renderErrors[entry.id]);
  const clearRenderErrors = useExtensionStore((s) => s.clearRenderErrors);

  const isApproveBusy = !!busy[`${entry.id}:approve`];
  const isActivateBusy = !!busy[`${entry.id}:activate`];
  const isDeactivateBusy = !!busy[`${entry.id}:deactivate`];
  const isUninstallBusy = !!busy[`${entry.id}:uninstall`];
  const anyBusy = isApproveBusy || isActivateBusy || isDeactivateBusy || isUninstallBusy;

  // Trusted-tier extensions require explicit TOFU approval before activation.
  // The Approve button opens the consent modal (which calls `approve_extension`
  // on confirm). Sandbox extensions auto-activate on install — no approval
  // needed (their trust boundary is the iframe sandbox, not a pin).
  const needsApproval = !builtin && entry.tier === 'trusted' && !entry.trusted;
  const isActive = builtin
    ? (entry.id === 'builtin:translation' ? enableTranslationPanel
      : entry.id === 'builtin:activity' ? enableActivityPanel
      : entry.id === 'builtin:sessions' ? enableSessionsPanel
      : entry.id === 'builtin:knowledge' ? enableKnowledgePanel
      : false)
    : state === 'active';
  const toggleBusy = isActivateBusy || isDeactivateBusy;
  const toggleValue = isActive && !toggleBusy;

  const handleApprove = useCallback(() => {
    void openConsent(entry.id);
  }, [entry.id, openConsent]);

  const handleUninstall = useCallback(async () => {
    if (!isTauri()) {
      void uninstall(entry.id);
      return;
    }
    const { confirm } = await import('@tauri-apps/plugin-dialog');
    const ok = await confirm(t('settings:extensions.uninstallConfirm.message'), {
      title: t('settings:extensions.uninstallConfirm.title'),
      okLabel: t('settings:extensions.uninstallConfirm.confirm'),
      cancelLabel: t('settings:extensions.uninstallConfirm.cancel'),
    });
    if (!ok) return;
    void uninstall(entry.id);
  }, [entry.id, uninstall, t]);

  const displayName = builtin && nameKey ? t(nameKey) : entry.name;
  const displayDesc = builtin && descKey ? t(descKey) : description;

  return (
    <div className="ext-card flex flex-col gap-1.5 rounded-lg border border-brd bg-surf p-2.5">
      <div className="flex items-center gap-2">
        <ExtensionIcon icon={icon} iconDark={row.iconDark} name={displayName} size={18} />
        <span className="min-w-0 flex-1 truncate text-[length:var(--fs-sub)] font-semibold text-t1" title={entry.id}>
          {displayName}
        </span>
        <div className="flex shrink-0 items-center gap-1.5">
          {needsApproval ? (
            <button
              className="btn btn-g btn-sm"
              disabled={anyBusy}
              onClick={handleApprove}
            >
              {isApproveBusy ? t('settings:extensions.approving') : t('settings:extensions.approve')}
            </button>
          ) : (
            <Toggle
              label={displayName}
              value={toggleValue}
              onChange={(v) => {
                if (builtin) {
                  if (entry.id === 'builtin:translation') setEnableTranslationPanel(v);
                  else if (entry.id === 'builtin:activity') setEnableActivityPanel(v);
                  else if (entry.id === 'builtin:sessions') setEnableSessionsPanel(v);
                  else if (entry.id === 'builtin:knowledge') setEnableKnowledgePanel(v);
                  return;
                }
                if (v && !isActive) void activate(entry.id);
                else if (!v && isActive) void deactivate(entry.id);
              }}
            />
          )}
          {!builtin && (
            <button
              type="button"
              className="flex h-6 w-6 items-center justify-center rounded text-t3 transition-colors hover:bg-hov hover:text-[var(--red)] disabled:opacity-40"
              disabled={anyBusy}
              onClick={handleUninstall}
              aria-label={t('settings:extensions.uninstall')}
              title={t('settings:extensions.uninstallTitle')}
            >
              <Trash2 size={13} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1">
        <span className={`rounded border px-1.5 py-0.5 text-[length:var(--fs-meta)] ${stateBadgeClass(state)}`}>
          {stateLabel(state)}
        </span>
        {builtin ? (
          <span className="rounded border border-acc/30 bg-accdim px-1.5 py-0.5 text-[length:var(--fs-meta)] text-acc">
            {t('settings:extensions.builtin')}
          </span>
        ) : entry.tier === 'trusted' ? (
          <span className="rounded border border-brd2 bg-surf2 px-1.5 py-0.5 text-[length:var(--fs-meta)] text-t2">
            {tierLabel(entry.tier)}
          </span>
        ) : null}
        {!builtin && entry.trusted && (
          <span className="rounded border border-acc/30 bg-accdim px-1.5 py-0.5 text-[length:var(--fs-meta)] text-acc">
            {t('settings:extensions.approved')}
          </span>
        )}
        {!builtin && (
          <span className="ml-auto shrink-0 font-mono text-[length:var(--fs-meta)] text-t3">{entry.version}</span>
        )}
      </div>

      {displayDesc && (
        <p className="m-0 truncate text-[length:var(--fs-meta)] text-t3" title={displayDesc}>
          {displayDesc}
        </p>
      )}

      {error && (
        <div className="text-[length:var(--fs-meta)] text-[var(--red)] break-words">
          {error}
        </div>
      )}
      {renderErrors?.length ? (
        <div className="flex items-center gap-1.5 text-[length:var(--fs-meta)] text-amber-700 dark:text-amber-400">
          <TriangleAlert size={12} className="shrink-0" />
          <span className="truncate" title={renderErrors[renderErrors.length - 1].message}>
            {t('settings:extensions.renderError', { label: renderErrors[renderErrors.length - 1].label })}
          </span>
          <button
            className="ml-auto shrink-0 underline hover:text-t1"
            onClick={() => clearRenderErrors(entry.id)}
          >
            {t('settings:extensions.clearRenderError')}
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** A single catalog entry in the Store tab. Mirrors `ExtensionRowCard`'s
 * layout (icon + name + version + tier + description) but the action button is
 * Install / Installed rather than the activate/uninstall pair. Install state is
 * derived from the installed `rows` (id match) — no extra store field.
 * Exported: also rendered by the collectors settings store tab (catalog
 * entries with `type: 'collector'`). */
export function StoreEntryCard({ entry }: { entry: CatalogEntry }) {
  const { t } = useTranslation();
  const rows = useExtensionStore((s) => s.rows);
  const installing = useExtensionStore((s) => s.installing);
  const installFromUrl = useExtensionStore((s) => s.installFromUrl);
  // Reuse the per-action busy map; store installs use the `store-install` action
  // suffix (see extensionStore.installFromUrl) so a store install and a manual
  // uninstall of the same id can't mask each other's busy flag.
  const busy = useExtensionStore(useShallow((s) => !!s.busy[`${entry.id}:store-install`]));
  // Any installed row with the same id (trusted/sandbox, any version) counts as
  // "already installed" — MVP has no version-compare, so the exact version is
  // not surfaced here.
  const installedRow = rows.find((r) => r.entry.id === entry.id);
  const installed = !!installedRow;
  const isInstallingThis = installing ? installing.id === entry.id : false;
  // Resolve localized name/description for the current app locale. catalog
  // fields may be a plain string (no translation needed) or a {locale:text}
  // object — pickCatalogText falls back zh → en → first available so a
  // single-locale entry still renders. `i18n.language` mirrors
  // useLocaleStore.locale (kept in sync by setLocale).
  const lang = i18n.language;
  const displayName = pickCatalogText(entry.name, lang) ?? entry.id;
  const displayDesc = pickCatalogText(entry.description, lang);

  return (
    <div className="ext-card flex flex-col gap-1.5 rounded-lg border border-brd bg-surf p-2.5">
      <div className="flex items-center gap-2">
        <ExtensionIcon icon={entry.icon} name={displayName} size={18} />
        <span className="min-w-0 flex-1 truncate text-[length:var(--fs-sub)] font-semibold text-t1" title={entry.id}>
          {displayName}
        </span>
        <div className="flex shrink-0 items-center gap-1.5">
          {installed ? (
            <span className="text-[length:var(--fs-meta)] text-t3">{t('settings:extensions.store.installed')}</span>
          ) : (
            <button
              className="btn btn-p btn-sm"
              disabled={busy || !!installing}
              onClick={() => void installFromUrl(entry)}
            >
              {isInstallingThis || busy
                ? t('settings:extensions.store.installing')
                : t('settings:extensions.store.install')}
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1">
        <span className="rounded border border-brd2 bg-surf2 px-1.5 py-0.5 text-[length:var(--fs-meta)] text-t2">
          {tierLabel(entry.tier)}
        </span>
        {(entry.contributesContainers ?? 0) > 0 && (
          <span className="rounded border border-acc/30 bg-accdim px-1.5 py-0.5 text-[length:var(--fs-meta)] text-acc">
            {t('settings:extensions.store.containers')}
          </span>
        )}
        {entry.author && (
          <span className="truncate text-[length:var(--fs-meta)] text-t3">{entry.author}</span>
        )}
        <span className="ml-auto shrink-0 font-mono text-[length:var(--fs-meta)] text-t3">{entry.version}</span>
      </div>

      {displayDesc && (
        <p className="m-0 truncate text-[length:var(--fs-meta)] text-t3" title={displayDesc}>
          {displayDesc}
        </p>
      )}
    </div>
  );
}


export function ExtensionsSettings() {
  const { t } = useTranslation();
  const rows = useExtensionStore((s) => s.rows);
  // The Extensions tab excludes container extensions — they're managed in the
  // Containers tab, so don't duplicate them here.
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive' | 'attention'>('all');
  const installedRows = rows.filter((r) => (r.contributesContainers ?? 0) === 0);

  // Search matches what people actually know an extension by: its current-
  // language name, its id, and its one-line description.
  const matchesQuery = useCallback((name: string, id: string, description: string) => {
    const needle = query.trim().toLowerCase();
    if (!needle) return true;
    return name.toLowerCase().includes(needle)
      || id.toLowerCase().includes(needle)
      || description.toLowerCase().includes(needle);
  }, [query]);

  const rowStatus = useCallback((row: ExtensionRow): 'active' | 'inactive' | 'attention' => {
    const needsApproval = !row.builtin && row.entry.tier === 'trusted' && !row.entry.trusted;
    if (row.state === 'failed' || needsApproval) return 'attention';
    return row.state === 'active' ? 'active' : 'inactive';
  }, []);

  const rowName = useCallback((row: ExtensionRow) => (row.builtin && row.nameKey ? t(row.nameKey) : row.entry.name), [t]);
  const rowDesc = useCallback((row: ExtensionRow) => (row.builtin && row.descKey ? t(row.descKey) : row.description ?? ''), [t]);

  const counts = {
    all: installedRows.length,
    active: installedRows.filter((r) => rowStatus(r) === 'active').length,
    inactive: installedRows.filter((r) => rowStatus(r) === 'inactive').length,
    attention: installedRows.filter((r) => rowStatus(r) === 'attention').length,
  };

  const visibleRows = installedRows.filter((row) => {
    if (statusFilter !== 'all' && rowStatus(row) !== statusFilter) return false;
    return matchesQuery(rowName(row), row.entry.id, rowDesc(row));
  });

  const refreshing = useExtensionStore((s) => s.refreshing);
  const installing = useExtensionStore((s) => s.installing);
  const error = useExtensionStore((s) => s.error);
  const refresh = useExtensionStore((s) => s.refresh);
  const installFromFolder = useExtensionStore((s) => s.installFromFolder);
  const installFromZip = useExtensionStore((s) => s.installFromZip);
  const clearError = useExtensionStore((s) => s.clearError);
  // Store (catalog) selectors.
  const catalog = useExtensionStore((s) => s.catalog);
  const catalogLoading = useExtensionStore((s) => s.catalogLoading);
  const catalogError = useExtensionStore((s) => s.catalogError);
  const fetchCatalog = useExtensionStore((s) => s.fetchCatalog);
  const installFromRawUrl = useExtensionStore((s) => s.installFromRawUrl);
  const catalogEntries = catalog.filter((e) => e.type !== 'collector');
  // Catalog text is localized (`LocalizedText`), so resolve name/description
  // for the current locale before matching — the same resolution the store
  // card renders with, so search hits what the user sees.
  const catalogVisible = catalogEntries.filter((e) =>
    matchesQuery(
      pickCatalogText(e.name, i18n.language) ?? e.id,
      e.id,
      pickCatalogText(e.description, i18n.language) ?? '',
    ),
  );
  const [folderOpen, setFolderOpen] = useState(false);
  const [zipOpen, setZipOpen] = useState(false);
  const [urlInput, setUrlInput] = useState('');
  // Tab is component-local UI state (only this component reads it), so useState
  // per state-management.md — no store needed.
  const [tab, setTab] = useState<'installed' | 'containers' | 'store'>('installed');

  // Refresh on mount + whenever the tab gains focus (cheap; guards against
  // external mutation). The listener in App.tsx also calls refresh on
  // lifecycle events, so this is best-effort, not the only path.
  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Lazy-load the catalog when the user switches to the Store tab and it's
  // not loaded yet (or errored and they switch back to retry). Never refetch
  // while a load is in flight.
  useEffect(() => {
    if (tab === 'store' && !catalogLoading && catalog.length === 0 && !catalogError) {
      void fetchCatalog();
    }
  }, [tab, catalogLoading, catalog.length, catalogError, fetchCatalog]);

  const handleInstallFromFolder = useCallback(async () => {
    if (folderOpen) return;
    setFolderOpen(true);
    clearError();
    try {
      if (!isTauri()) {
        return;
      }
      const { open } = await import('@tauri-apps/plugin-dialog');
      const picked = await open({ directory: true, multiple: false });
      if (!picked || Array.isArray(picked)) return;
      await installFromFolder(picked as string);
    } finally {
      setFolderOpen(false);
    }
  }, [folderOpen, installFromFolder, clearError]);

  const handleInstallFromZip = useCallback(async () => {
    if (zipOpen) return;
    setZipOpen(true);
    clearError();
    try {
      if (!isTauri()) {
        return;
      }
      const { open } = await import('@tauri-apps/plugin-dialog');
      const picked = await open({
        filters: [{ name: 'Extension zip', extensions: ['zip'] }],
        multiple: false,
      });
      if (!picked || Array.isArray(picked)) return;
      await installFromZip(picked as string);
    } finally {
      setZipOpen(false);
    }
  }, [zipOpen, installFromZip, clearError]);

  return (
    <div className="mb-8">
      <div className="pb-3 mb-5 border-b border-brd2 flex items-baseline gap-2">
        <div className="text-[length:var(--fs-title)] font-bold text-t1 tracking-[-0.01em]">
          {t('settings:extensions.title')}
        </div>
        <div className="text-[length:var(--fs-sub)] text-t3">
          {t('settings:extensions.description')}
        </div>
      </div>

      <div className="flex items-center gap-1 mb-3 border-b border-brd2">
        <button
          className={`px-3 py-1.5 text-[length:var(--fs-sub)] font-medium border-b-2 -mb-px ${tab === 'installed' ? 'border-acc text-t1' : 'border-transparent text-t3 hover:text-t2'}`}
          onClick={() => setTab('installed')}
        >
          {t('settings:extensions.store.tabInstalled')}
        </button>
        <button
          className={`px-3 py-1.5 text-[length:var(--fs-sub)] font-medium border-b-2 -mb-px ${tab === 'containers' ? 'border-acc text-t1' : 'border-transparent text-t3 hover:text-t2'}`}
          onClick={() => setTab('containers')}
        >
          {t('settings:extensions.store.tabContainers')}
        </button>
        <button
          className={`px-3 py-1.5 text-[length:var(--fs-sub)] font-medium border-b-2 -mb-px ${tab === 'store' ? 'border-acc text-t1' : 'border-transparent text-t3 hover:text-t2'}`}
          onClick={() => setTab('store')}
        >
          {t('settings:extensions.store.tabStore')}
        </button>
      </div>

      {(tab === 'installed' || tab === 'store') && (
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <input
            value={query}
            aria-label={t('settings:extensions.searchPlaceholder')}
            placeholder={t('settings:extensions.searchPlaceholder')}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); setQuery(''); } }}
            className="h-[28px] min-w-[180px] flex-1 rounded-md border border-[var(--inp-brd)] bg-inp px-2 text-[length:var(--fs-desc)] text-t1 outline-none placeholder:text-t3"
          />
          {tab === 'installed' && (
            <>
              <button
                className="btn btn-g btn-sm"
                disabled={!!installing || folderOpen || zipOpen || !isTauri()}
                onClick={handleInstallFromFolder}
              >
                {installing ? t('settings:extensions.installing', { id: installing.id }) : t('settings:extensions.installFromFolder')}
              </button>
              <button
                className="btn btn-g btn-sm"
                disabled={!!installing || folderOpen || zipOpen || !isTauri()}
                onClick={handleInstallFromZip}
              >
                {installing ? t('settings:extensions.installing', { id: installing.id }) : t('settings:extensions.installFromZip')}
              </button>
              <button className="btn btn-g btn-sm" disabled={refreshing} onClick={() => void refresh()}>
                {refreshing ? t('settings:extensions.refreshing') : t('settings:extensions.refresh')}
              </button>
            </>
          )}
          {tab === 'store' && (
            <button className="btn btn-g btn-sm" disabled={catalogLoading} onClick={() => void fetchCatalog()}>
              {catalogLoading ? t('settings:extensions.store.refreshing') : t('settings:extensions.store.refresh')}
            </button>
          )}
        </div>
      )}

      {tab === 'installed' && (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-1.5">
            {(['all', 'active', 'inactive', 'attention'] as const).map((key) => (
              <button
                key={key}
                type="button"
                aria-pressed={statusFilter === key}
                onClick={() => setStatusFilter(key)}
                className={`rounded-md border px-2 py-1 text-[length:var(--fs-meta)] font-ui transition-colors ${statusFilter === key ? 'border-acc bg-accdim text-acc' : 'border-brd bg-surf text-t2 hover:bg-hov hover:text-t1'}`}
              >
                {t(`settings:extensions.filters.${key}`)}
                <span className={`ml-1.5 ${statusFilter === key ? 'text-acc' : 'text-t3'}`}>{counts[key]}</span>
              </button>
            ))}
          </div>

          {error && (
            <div className="bg-[color-mix(in_srgb,var(--red)_10%,transparent)] border border-[color-mix(in_srgb,var(--red)_30%,transparent)] text-[var(--red)] text-[length:var(--fs-meta)] rounded-md p-2 mb-3 break-words">
              {error}
            </div>
          )}

          {installedRows.length === 0 ? (
            <div className="text-[length:var(--fs-desc)] text-t3 bg-surf2 border border-brd2 rounded-md p-4 text-center">
              {t('settings:extensions.empty')}
            </div>
          ) : visibleRows.length === 0 ? (
            <div className="flex flex-col items-center gap-2 rounded-md border border-brd2 bg-surf2 p-4 text-center">
              <span className="text-[length:var(--fs-desc)] text-t3">{t('settings:extensions.noResults')}</span>
              <button
                type="button"
                className="text-[length:var(--fs-meta)] text-acc hover:underline"
                onClick={() => { setQuery(''); setStatusFilter('all'); }}
              >{t('settings:extensions.clearFilters')}</button>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {visibleRows.map((row) => (
                <ExtensionRowCard key={row.entry.id} row={row} />
              ))}
            </div>
          )}
        </>
      )}

      {tab === 'containers' && (
        <ContainersSettings />
      )}

      {tab === 'store' && (
        <>

          {/* Install from URL — point-to-point sharing that bypasses the catalog.
              Paste a github.com Release zip URL; the id is resolved from the
              zip's manifest on the Rust side. */}
          <div className="flex items-center gap-2 mb-3">
            <input
              className="flex-1 min-w-0 text-[length:var(--fs-sub)] bg-surf2 border border-brd2 rounded-md px-2 py-1 text-t1 placeholder:text-t3 focus:outline-none focus:border-acc"
              placeholder={t('settings:extensions.store.urlPlaceholder')}
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && urlInput.trim() && !installing) {
                  void installFromRawUrl(urlInput.trim()).then(() => setUrlInput(''));
                }
              }}
              disabled={!isTauri() || !!installing}
            />
            <button
              className="btn btn-p btn-sm shrink-0"
              disabled={!isTauri() || !!installing || !urlInput.trim()}
              onClick={() => {
                const u = urlInput.trim();
                if (u) void installFromRawUrl(u).then(() => setUrlInput(''));
              }}
            >
              {installing ? t('settings:extensions.installing', { id: installing.id }) : t('settings:extensions.store.installFromUrl')}
            </button>
          </div>

          {(error || catalogError) && (
            <div className="bg-[color-mix(in_srgb,var(--red)_10%,transparent)] border border-[color-mix(in_srgb,var(--red)_30%,transparent)] text-[var(--red)] text-[length:var(--fs-meta)] rounded-md p-2 mb-3 break-words">
              {error || catalogError}
            </div>
          )}

          {catalogEntries.length === 0 ? (
            <div className="text-[length:var(--fs-desc)] text-t3 bg-surf2 border border-brd2 rounded-md p-4 text-center">
              {catalogLoading ? t('settings:extensions.store.refreshing') : t('settings:extensions.store.empty')}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {catalogVisible.length === 0 ? (
                <div className="col-span-full rounded-md border border-brd2 bg-surf2 p-4 text-center text-[length:var(--fs-desc)] text-t3">
                  {t('settings:extensions.noResults')}
                </div>
              ) : catalogVisible.map((entry) => (
                <StoreEntryCard key={entry.id} entry={entry} />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
