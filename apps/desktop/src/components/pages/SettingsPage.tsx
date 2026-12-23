import { useEffect, useRef, useState } from 'react';
import { useNavStore } from '@/store/navStore';
import { useAppearanceStore, FONT_SIZE_MIN, FONT_SIZE_MAX } from '@/store/appearanceStore';
import { useEditorPrefsStore, type ReadingWidth } from '@/store/editorPrefsStore';
import { usePrefsStore } from '@/store/prefsStore';
import { useVaultStore } from '@/store/vaultStore';
import { useToastStore } from '@/store/toastStore';
import { Select } from '@/components/common/Select';
import { CliSettings } from '@/components/settings/CliSettings';
import { ModelServicesSettings } from '@/components/settings/ModelServicesSettings';
import { ExtensionsSettings } from '@/components/settings/ExtensionsSettings';
import { VoiceSettings, VoiceHotkeyRecorder } from '@/components/settings/VoiceSettings';
import { FileTemplatesSettings } from '@/components/settings/FileTemplatesSettings';
import { PetSettings } from '@/components/settings/PetSettings';
import { NotificationsSettings } from '@/components/settings/NotificationsSettings';
import { StorageSharingSettings } from '@/components/settings/StorageSharingSettings';
import { ShortcutEditor } from '@/components/settings/ShortcutEditor';
import { ScriptRuntimesSettings } from '@/components/settings/ScriptRuntimesSettings';
import { LanguageSwitcher } from '@/components/shell/LanguageSwitcher';
import { Toggle, NAV_GROUPS, SectionHeader } from '@/components/settings/primitives';
import { Lock, ChevronLeft } from 'lucide-react';
import { THEMES } from '@/editor/codeThemes';
import { editorFontStack } from '@/editor/fontStack';
import { useTranslation } from 'react-i18next';
import { isMacPlatform } from '@/utils/shellSidecar';

/** Read-only application-level shortcuts (document-level, handled in App.tsx).
 *  Not yet rebindable — shown for discoverability. Modifier glyph is platform
 *  primary (⌘ on macOS, Ctrl elsewhere), matching ShortcutEditor's symbol set. */
const PRIMARY_MOD = isMacPlatform() ? '⌘' : 'Ctrl';
/** Three named sizes; the number input beside them covers everything else. */
const FONT_SIZE_OPTIONS = Array.from({ length: FONT_SIZE_MAX - FONT_SIZE_MIN + 1 }, (_, i) => FONT_SIZE_MIN + i);
const FONT_SIZE_PRESETS: { value: number; labelKey: string }[] = [
  { value: 12, labelKey: 'settings:appearance.fontSize.presets.compact' },
  { value: 14, labelKey: 'settings:appearance.fontSize.presets.default' },
  { value: 16, labelKey: 'settings:appearance.fontSize.presets.comfortable' },
];
/** Reading measure in three steps; the pixel values live in
 *  markdown-preview.css (600 / 684 / 880). */
const READING_WIDTH_PRESETS: { value: ReadingWidth; labelKey: string }[] = [
  { value: 'compact', labelKey: 'settings:editor.readingWidth.compact' },
  { value: 'standard', labelKey: 'settings:editor.readingWidth.standard' },
  { value: 'relaxed', labelKey: 'settings:editor.readingWidth.relaxed' },
];
const EDITING_SHORTCUT_IDS = ['save', 'bold', 'italic', 'strikethrough', 'code', 'link'];
const VIEW_SHORTCUT_IDS = ['presentationMode', 'cycleViewMode', 'previewZoomIn', 'previewZoomOut', 'previewZoomReset'];
const GLOBAL_SHORTCUT_IDS = ['togglePetPanel'];
const KNOWN_SHORTCUT_IDS = new Set([...EDITING_SHORTCUT_IDS, ...VIEW_SHORTCUT_IDS, ...GLOBAL_SHORTCUT_IDS]);

/** Editor font choices: web fonts loaded in index.css plus the common system
 *  monospace faces (SF Mono / Menlo / Monaco on macOS, Consolas / Cascadia on
 *  Windows). The editor always appends a monospace fallback chain. */
const EDITOR_FONTS = [
  { value: 'Cascadia Code', label: 'Cascadia Code' },
  { value: 'Consolas', label: 'Consolas' },
  { value: 'DM Mono', label: 'DM Mono' },
  { value: 'Fira Code', label: 'Fira Code' },
  { value: 'IBM Plex Mono', label: 'IBM Plex Mono' },
  { value: 'Inconsolata', label: 'Inconsolata' },
  { value: 'JetBrains Mono', label: 'JetBrains Mono' },
  { value: 'Menlo', label: 'Menlo' },
  { value: 'Monaco', label: 'Monaco' },
  { value: 'Roboto Mono', label: 'Roboto Mono' },
  { value: 'SF Mono', label: 'SF Mono' },
  { value: 'Source Code Pro', label: 'Source Code Pro' },
  { value: 'Space Mono', label: 'Space Mono' },
];

/** Section label for the shortcut sheet. Reads as a heading (not a caption):
 *  full-strength text, then a hairline that carries the eye across the row so
 *  four groups stay separable without adding height. */
function ShortcutGroupLabel({ label, hint }: { label: string; hint?: string }) {
  return (
    <div className="mb-1.5 mt-6 flex items-baseline gap-2">
      <h2 className="m-0 shrink-0 text-[length:var(--fs-lead)] font-semibold tracking-[-0.01em] text-t1">{label}</h2>
      {hint && <span className="min-w-0 truncate text-[length:var(--fs-meta)] text-t3">{hint}</span>}
    </div>
  );
}

const APP_SHORTCUTS: { id: string; keys: string[] }[] = [
  { id: 'focusMode', keys: [PRIMARY_MOD, 'Shift', 'Enter'] },
  { id: 'globalSearch', keys: [PRIMARY_MOD, 'Shift', 'F'] },
  { id: 'commandPalette', keys: [PRIMARY_MOD, 'P'] },
  { id: 'selectAll', keys: [PRIMARY_MOD, 'A'] },
];

export function SettingsPage() {
  const { t } = useTranslation();
  const settingsTab = useNavStore((s) => s.settingsTab);
  const setSettingsTab = useNavStore((s) => s.setSettingsTab);
  const setCurrentPage = useNavStore((s) => s.setCurrentPage);

  const theme = useAppearanceStore((s) => s.theme);
  const setTheme = useAppearanceStore((s) => s.setTheme);
  const codeTheme = useAppearanceStore((s) => s.codeTheme);
  const setCodeTheme = useAppearanceStore((s) => s.setCodeTheme);
  const fontFamily = useAppearanceStore((s) => s.fontFamily);
  const setFontFamily = useAppearanceStore((s) => s.setFontFamily);
  const fontSize = useAppearanceStore((s) => s.fontSize);
  const showAiPanel = useAppearanceStore((s) => s.showAiPanel);
  const showStatusBar = useAppearanceStore((s) => s.showStatusBar);
  const showHiddenFiles = useAppearanceStore((s) => s.showHiddenFiles);
  const excludePatterns = useAppearanceStore((s) => s.excludePatterns);
  const setFontSize = useAppearanceStore((s) => s.setFontSize);
  const setShowAiPanel = useAppearanceStore((s) => s.setShowAiPanel);
  const setShowStatusBar = useAppearanceStore((s) => s.setShowStatusBar);
  const setShowHiddenFiles = useAppearanceStore((s) => s.setShowHiddenFiles);
  const setExcludePatterns = useAppearanceStore((s) => s.setExcludePatterns);
  const linkOpenMode = useAppearanceStore((s) => s.linkOpenMode);
  const setLinkOpenMode = useAppearanceStore((s) => s.setLinkOpenMode);
  const showTrayIcon = useAppearanceStore((s) => s.showTrayIcon);
  // The real vault, not the placeholder name the appearance store carries
  // before a vault is opened — a settings line that names a vault that does
  // not exist is worse than naming none.
  const currentVaultName = useVaultStore((s) => s.currentVault?.name ?? null);
  const setShowTrayIcon = useAppearanceStore((s) => s.setShowTrayIcon);

  const editorFont = useEditorPrefsStore((s) => s.editorFont);
  const editorFontSize = useEditorPrefsStore((s) => s.editorFontSize);
  const tabSize = useEditorPrefsStore((s) => s.tabSize);
  const showLineNumbers = useEditorPrefsStore((s) => s.showLineNumbers);
  const autoSave = useEditorPrefsStore((s) => s.autoSave);
  const enableMarkdownLiveMode = useEditorPrefsStore((s) => s.enableMarkdownLiveMode);
  const enableMarkdownSplitMode = useEditorPrefsStore((s) => s.enableMarkdownSplitMode);
  const readingWidth = useEditorPrefsStore((s) => s.readingWidth);
  const setEditorFont = useEditorPrefsStore((s) => s.setEditorFont);
  const setEditorFontSize = useEditorPrefsStore((s) => s.setEditorFontSize);
  const setTabSize = useEditorPrefsStore((s) => s.setTabSize);
  const setShowLineNumbers = useEditorPrefsStore((s) => s.setShowLineNumbers);
  const setAutoSave = useEditorPrefsStore((s) => s.setAutoSave);
  const setEnableMarkdownLiveMode = useEditorPrefsStore((s) => s.setEnableMarkdownLiveMode);
  const setEnableMarkdownSplitMode = useEditorPrefsStore((s) => s.setEnableMarkdownSplitMode);
  const setReadingWidth = useEditorPrefsStore((s) => s.setReadingWidth);

  const shortcuts = usePrefsStore((s) => s.shortcuts);
  const resetShortcuts = usePrefsStore((s) => s.resetShortcuts);
  const replaceShortcuts = usePrefsStore((s) => s.replaceShortcuts);
  const [resetArmed, setResetArmed] = useState(false);
  const shortsById = new Map(shortcuts.map((shortcut) => [shortcut.id, shortcut]));
  const otherShortcuts = shortcuts.filter((shortcut) => !KNOWN_SHORTCUT_IDS.has(shortcut.id));

  const [navQuery, setNavQuery] = useState('');
  const contentRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  // A new tab is a new destination: start at its top, never inherit the
  // previous tab's scroll offset.
  useEffect(() => {
    if (contentRef.current) contentRef.current.scrollTop = 0;
  }, [settingsTab]);

  // "/" jumps to the settings search from anywhere outside a text field —
  // the same quick-find reflex people have in command palettes.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.querySelector('.dlg-overlay')) return;
      const el = document.activeElement as HTMLElement | null;
      const typing = !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
      if (typing) return;
      e.preventDefault();
      searchRef.current?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const [excludeInput, setExcludeInput] = useState<{ value: string } | null>(null);

  // 12 entries are cheap to scan visually but expensive to remember; the
  // search narrows the same list rather than adding a second navigation.
  const navQueryNorm = navQuery.trim().toLowerCase();
  const visibleGroups = NAV_GROUPS
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => !navQueryNorm || t(item.nameKey).toLowerCase().includes(navQueryNorm)),
    }))
    .filter((group) => group.items.length > 0);

  /** Commit one exclusion rule to the current vault's scope. */
  const addExcludePattern = (raw: string) => {
    const value = raw.trim();
    if (!value) return;
    const next = excludePatterns.trim() ? `${excludePatterns.trimEnd()}\n${value}` : value;
    setExcludePatterns(next);
    void import('@/store/vaultStore').then((m) => m.useVaultStore.getState().refreshFileTree());
  };

  const removeExcludePattern = (pattern: string) => {
    const next = excludePatterns.split('\n').map((line) => line.trim()).filter((line) => line !== pattern).join('\n');
    setExcludePatterns(next);
    void import('@/store/vaultStore').then((m) => m.useVaultStore.getState().refreshFileTree());
  };

  /** Two-step reset: arm, then confirm. Undo restores the captured snapshot
   *  and re-registers the OS-global accelerator (see prefsStore). */
  const handleReset = () => {
    const previous = shortcuts;
    resetShortcuts();
    setResetArmed(false);
    useToastStore.getState().push(t('settings:shortcuts.resetDone'), {
      label: t('settings:shortcuts.undo'),
      run: () => replaceShortcuts(previous),
    });
  };

  return (
    <div className="settings-page flex flex-row max-w-none h-full relative flex-1">
      <a href="#settings-content" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-md focus:bg-panel focus:px-3 focus:py-1.5 focus:text-t1 focus:border focus:border-acc">{t('settings:nav.skip')}</a>
      {/* Left navigation */}
      <nav aria-label={t('settings:nav.ariaLabel')} className="sn w-[190px] shrink-0 bg-panel border-r border-brd flex flex-col overflow-hidden">
        <div className="px-[7px] pt-[9px] pb-1 shrink-0">
          <input
            ref={searchRef}
            type="search"
            value={navQuery}
            aria-label={t('settings:nav.search')}
            placeholder={t('settings:nav.search')}
            onChange={(e) => setNavQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); setNavQuery(''); } }}
            className="w-full h-[28px] rounded-md border border-brd2 bg-inp px-2 text-[length:var(--fs-desc)] font-ui text-t1 outline-none focus:border-acc"
          />
        </div>
        <div className="flex-1 overflow-y-auto py-[6px] px-[7px]">
          {visibleGroups.map((group) => (
            <div className="mb-[13px]" key={group.labelKey}>
              <div className="mb-1 mt-3 px-2 text-[length:var(--fs-row)] font-semibold tracking-[.04em] text-t2">{t(group.labelKey)}</div>
              {group.items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-current={settingsTab === item.id ? 'page' : undefined}
                  className={`sn-item flex items-center gap-2 py-[7px] px-[9px] rounded-md cursor-pointer text-[length:var(--fs-desc)] transition-all duration-100 border w-full text-left font-ui ${settingsTab === item.id ? 'border-acc bg-accdim text-acc' : 'border-transparent text-t2 bg-transparent hover:bg-hov hover:text-t1'}`}
                  onClick={() => setSettingsTab(item.id)}
                >
                  {item.icon} {t(item.nameKey)}
                </button>
              ))}
            </div>
          ))}
          {visibleGroups.length === 0 && (
            <p className="m-0 px-2 py-3 text-[length:var(--fs-desc)] leading-relaxed text-t3">{t('settings:nav.noResults')}</p>
          )}
        </div>
        <div className="py-2 px-[7px] border-t border-brd shrink-0">
          <button type="button" className="sn-back-btn flex items-center gap-2 py-[7px] px-[9px] rounded-md cursor-pointer text-t2 text-[length:var(--fs-desc)] transition-all duration-100 border-none bg-transparent w-full text-left font-ui hover:bg-hov hover:text-t1" onClick={() => setCurrentPage('editor')}>
            <ChevronLeft size={14} aria-hidden="true" />
            {t('settings:nav.backToEditor')}
          </button>
        </div>
      </nav>

      {/* Right panel: flex-1 min-w-0 so wide tabs (models 2-col, voice inputs,
          templates editor) shrink to fit instead of pushing past viewport.
          cli uses the narrow 50vw column — its cards (input + 2 buttons) are
          compact and don't need full width. overflow-x-hidden clips any
          residual unbreakable content (long URLs, file paths). */}
      <div ref={contentRef} id="settings-content" tabIndex={-1} className="sc2 flex-1 overflow-y-auto overflow-x-hidden pt-[22px] pb-2 px-[26px] min-w-0">
        <div className={`mx-auto w-full ${settingsTab === 'models' || settingsTab === 'voice' ? '' : 'max-w-[880px]'}`}>
        {/* -- 外观 -- */}
        {settingsTab === 'appearance' && (
          <div className="mb-8">
            <div className="pb-3 mb-5 border-b border-brd2 flex items-baseline gap-2">
              <h1 className="text-[length:var(--fs-title)] font-bold text-t1 tracking-[-0.01em] m-0">{t('settings:appearance.title')}</h1>
              <div className="text-[length:var(--fs-sub)] text-t3">{t('settings:appearance.description')}</div>
            </div>
            <div className="mb-3.5">
              <div id="settings-theme-label" className="text-[length:var(--fs-desc)] font-semibold text-t2 mb-[5px] flex items-center gap-1.5">{t('settings:appearance.theme.label')}</div>
              <div role="radiogroup" aria-labelledby="settings-theme-label" className="grid grid-cols-3 gap-2 mb-3">
                <button
                  type="button"
                  role="radio"
                  aria-checked={theme === 'dark'}
                  onClick={() => setTheme('dark')}
                  className={`theme-card p-[11px] cursor-pointer rounded-lg border transition-all duration-100 ${theme === 'dark' ? 'border-acc bg-accdim text-acc' : 'border-brd text-t1 hover:border-acc'}`}
                >
                  <div className="h-[44px] rounded mb-[5px] border border-brd2 flex flex-col justify-center gap-[3px] px-2" style={{ background: '#0b0d14' }}><span className="block h-[3px] rounded-full" style={{ background: '#e2e8f8', width: '62%' }} /><span className="block h-[3px] rounded-full" style={{ background: '#9aa5c0', width: '84%' }} /><span className="block h-[3px] rounded-full" style={{ background: '#5b8af5', width: '38%' }} /></div>
                  <div className="text-[length:var(--fs-chip)] font-semibold text-center">{t('settings:appearance.theme.dark')}</div>
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={theme === 'light'}
                  onClick={() => setTheme('light')}
                  className={`theme-card p-[11px] cursor-pointer rounded-lg border transition-all duration-100 ${theme === 'light' ? 'border-acc bg-accdim text-acc' : 'border-brd text-t1 hover:border-acc'}`}
                >
                  <div className="h-[44px] rounded mb-[5px] border border-brd2 flex flex-col justify-center gap-[3px] px-2" style={{ background: '#f0f2f8' }}><span className="block h-[3px] rounded-full" style={{ background: '#1a2040', width: '62%' }} /><span className="block h-[3px] rounded-full" style={{ background: '#4a5580', width: '84%' }} /><span className="block h-[3px] rounded-full" style={{ background: '#3a6ef0', width: '38%' }} /></div>
                  <div className="text-[length:var(--fs-chip)] font-semibold text-center">{t('settings:appearance.theme.light')}</div>
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={theme === 'system'}
                  onClick={() => setTheme('system')}
                  className={`theme-card p-[11px] cursor-pointer rounded-lg border transition-all duration-100 ${theme === 'system' ? 'border-acc bg-accdim text-acc' : 'border-brd text-t1 hover:border-acc'}`}
                >
                  <div className="h-[44px] rounded mb-[5px] border border-brd2 flex flex-col justify-center gap-[3px] px-2" style={{ background: "linear-gradient(135deg, #0b0d14 50%, #f0f2f8 50%)" }}><span className="block h-[3px] rounded-full" style={{ background: "#9aa5c0", width: "62%" }} /><span className="block h-[3px] rounded-full" style={{ background: "#8892b0", width: "84%" }} /><span className="block h-[3px] rounded-full" style={{ background: "#5b8af5", width: "38%" }} /></div>
                  <div className="text-[length:var(--fs-chip)] font-semibold text-center">{t('settings:appearance.theme.system')}</div>
                </button>
              </div>
            </div>
            <LanguageSwitcher variant="row" />
            <SectionHeader label={t('settings:appearance.sections.text')} />
            <div className="tr">
              <div className="tr-info">
                <div id="font-size-label" className="text-[length:var(--fs-row)] font-semibold text-t1 mb-1">{t('settings:appearance.fontSize.label')}</div>
              </div>
              <div role="group" aria-labelledby="font-size-label" className="flex items-center gap-1">
                {FONT_SIZE_PRESETS.map((preset) => (
                  <button
                    key={preset.value}
                    type="button"
                    aria-pressed={fontSize === preset.value}
                    onClick={() => setFontSize(preset.value)}
                    className={`py-[5px] px-2.5 rounded-md text-[length:var(--fs-meta)] font-ui cursor-pointer border transition-all duration-100 ${fontSize === preset.value ? 'border-acc bg-accdim text-acc' : 'border-brd bg-surf text-t2 hover:bg-hov hover:text-t1'}`}
                  >{t(preset.labelKey)}</button>
                ))}
                <input
                  type="number"
                  min={FONT_SIZE_MIN}
                  max={FONT_SIZE_MAX}
                  value={fontSize}
                  aria-label={t('settings:appearance.fontSize.custom')}
                  onChange={(e) => {
                    const next = parseInt(e.target.value, 10);
                    if (Number.isFinite(next)) setFontSize(next);
                  }}
                  className="py-[5px] px-2 rounded-md text-[length:var(--fs-meta)] font-ui border border-brd bg-inp text-t1 outline-none w-[74px] text-center focus:border-acc"
                />
              </div>
            </div>
            <div className="tr">
              <div className="tr-info">
                <div className="text-[length:var(--fs-row)] font-semibold text-t1 mb-1">{t('settings:appearance.fontFamily.label')}</div>
                <p className="text-[length:var(--fs-desc)] text-t3 m-0 leading-relaxed">{t('settings:appearance.fontFamily.description')}</p>
              </div>
              <Select
                aria-label={t('settings:appearance.fontFamily.label')}
                className="max-w-[180px]"
                value={fontFamily}
                onChange={setFontFamily}
                options={[
                  { value: 'Sora', label: 'Sora' },
                  { value: 'Inter', label: 'Inter' },
                  { value: 'Roboto', label: 'Roboto' },
                  { value: 'Poppins', label: 'Poppins' },
                  { value: 'Noto Sans SC', label: t('settings:appearance.fontFamily.options.notoSansSC') },
                  { value: 'LXGW WenKai', label: t('settings:appearance.fontFamily.options.lxgwWenkai') },
                  { value: 'system-ui', label: t('settings:appearance.fontFamily.system') },
                ]}
              />
            </div>
            <SectionHeader label={t('settings:appearance.sections.panels')} />
            <div className="tr"><div className="tr-info"><div className="text-[length:var(--fs-row)] font-semibold text-t1 mb-1">{t('settings:appearance.panels.ai.label')}</div><p className="text-[length:var(--fs-desc)] text-t3 m-0 leading-relaxed">{t('settings:appearance.panels.ai.description')}</p></div><Toggle label={t('settings:appearance.panels.ai.label')} value={showAiPanel} onChange={(v) => setShowAiPanel(v)} /></div>
            <div className="tr"><div className="tr-info"><div className="text-[length:var(--fs-row)] font-semibold text-t1 mb-1">{t('settings:appearance.panels.statusBar.label')}</div><p className="text-[length:var(--fs-desc)] text-t3 m-0 leading-relaxed">{t('settings:appearance.panels.statusBar.description')}</p></div><Toggle label={t('settings:appearance.panels.statusBar.label')} value={showStatusBar} onChange={(v) => setShowStatusBar(v)} /></div>
            <SectionHeader label={t('settings:appearance.sections.fileTree')} />
            <p className="text-[length:var(--fs-desc)] text-t3 m-0 mb-2">
              {currentVaultName
                ? t('settings:appearance.sections.fileTreeScope', { vault: currentVaultName })
                : t('settings:appearance.sections.fileTreeScopeNone')}
            </p>
            <div className="tr"><div className="tr-info"><div className="text-[length:var(--fs-row)] font-semibold text-t1 mb-1">{t('settings:appearance.panels.hiddenFiles.label')}</div><p className="text-[length:var(--fs-desc)] text-t3 m-0 leading-relaxed">{t('settings:appearance.panels.hiddenFiles.description')}</p></div><Toggle label={t('settings:appearance.panels.hiddenFiles.label')} value={showHiddenFiles} onChange={(v) => { setShowHiddenFiles(v); import('@/store/vaultStore').then(m => m.useVaultStore.getState().refreshFileTree()); }} /></div>
            <div className="tr tr-plain">
              <div className="tr-info">
                <div className="text-[length:var(--fs-row)] font-semibold text-t1 mb-1">{t('settings:appearance.excludePatterns.label')}</div>
                <p className="text-[length:var(--fs-desc)] text-t3 m-0 leading-relaxed">{t('settings:appearance.excludePatterns.description')}</p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 py-3.5 border-b border-brd">
              {excludeInput ? (
                <input
                  autoFocus
                  aria-label={t('settings:appearance.excludePatterns.label')}
                  className="py-[5px] px-2.5 rounded-md text-[length:var(--fs-meta)] font-ui border border-[var(--inp-brd)] bg-inp text-t1 outline-none w-[180px]"
                  placeholder={t('settings:appearance.excludePatterns.prompt')}
                  value={excludeInput.value}
                  onChange={(e) => setExcludeInput({ value: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addExcludePattern(excludeInput.value);
                      setExcludeInput(null);
                    } else if (e.key === 'Escape') {
                      // Cancel: close without writing. Blur is a cancel too, so
                      // an accidental click elsewhere can never save a typo.
                      e.preventDefault();
                      setExcludeInput(null);
                    }
                  }}
                  onBlur={() => setExcludeInput(null)}
                />
              ) : (
                <button
                  type="button"
                  className="inline-flex items-center gap-1 h-[26px] px-2.5 rounded-md text-[length:var(--fs-meta)] font-ui cursor-pointer border border-dashed border-brd2 text-t3 hover:border-acc hover:text-acc transition-all duration-100 bg-transparent"
                  onClick={() => setExcludeInput({ value: '' })}
                >+ {t('settings:appearance.excludePatterns.add')}</button>
              )}
              {excludePatterns.split('\n').map(s => s.trim()).filter(s => s && !s.startsWith('#')).length === 0 && !excludeInput && (
                <span className="text-[length:var(--fs-meta)] text-t3 italic">{t('settings:appearance.excludePatterns.empty')}</span>
              )}
              {excludePatterns.split('\n').map(s => s.trim()).filter(s => s && !s.startsWith('#')).map((p) => (
                <span key={p} className="chip-in inline-flex items-center gap-1 h-[26px] pl-2.5 pr-1 rounded-md text-[length:var(--fs-meta)] font-ui bg-accdim text-t1 border border-brd2 max-w-[320px]">
                  <span title={p} className="font-mono leading-none truncate">{p}</span>
                  <button
                    type="button"
                    className="w-[18px] h-[18px] flex items-center justify-center rounded text-t3 hover:text-[var(--red)] hover:bg-hov transition-colors leading-none relative after:content-[''] after:absolute after:-inset-[3px]"
                    onClick={() => removeExcludePattern(p)}
                    aria-label={t('settings:appearance.excludePatterns.delete', { pattern: p })}
                  >×</button>
                </span>
              ))}
            </div>
            <SectionHeader label={t('settings:appearance.sections.system')} />
            <div className="tr"><div className="tr-info"><div className="text-[length:var(--fs-row)] font-semibold text-t1 mb-1">{t('settings:appearance.panels.tray.label')}</div><p className="text-[length:var(--fs-desc)] text-t3 m-0 leading-relaxed">{t('settings:appearance.panels.tray.description')}</p></div><Toggle label={t('settings:appearance.panels.tray.label')} value={showTrayIcon} onChange={(v) => { setShowTrayIcon(v); useToastStore.getState().push(t(v ? 'settings:appearance.panels.tray.savedOn' : 'settings:appearance.panels.tray.savedOff')); }} /></div>
          </div>
        )}

        {/* -- 编辑器 -- */}
        {settingsTab === 'editor' && (
          <div className="mb-8">
            <div className="pb-3 mb-5 border-b border-brd2 flex items-baseline gap-2">
              <h1 className="text-[length:var(--fs-title)] font-bold text-t1 tracking-[-0.01em] m-0">{t('settings:editor.title')}</h1>
              <div className="text-[length:var(--fs-sub)] text-t3">{t('settings:editor.description')}</div>
            </div>
            <div className="tr"><div className="tr-info"><div className="text-[length:var(--fs-row)] font-semibold text-t1 mb-1">{t('settings:editor.fontSize.label')}</div></div><Select aria-label={t('settings:editor.fontSize.label')} className="max-w-[180px]" value={String(editorFontSize)} onChange={(v) => setEditorFontSize(parseInt(v, 10))} options={FONT_SIZE_OPTIONS.map((size) => ({ value: String(size), label: `${size}px` }))} /></div>
            <div className="tr"><div className="tr-info"><div className="text-[length:var(--fs-row)] font-semibold text-t1 mb-1">{t('settings:editor.font.label')}</div></div><Select aria-label={t('settings:editor.font.label')} className="max-w-[180px]" value={editorFont} onChange={setEditorFont} options={EDITOR_FONTS} /></div>
            <div className="tr tr-col">
              <div className="w-full overflow-hidden rounded-lg border border-brd bg-surf2 px-3 py-2.5">
                <div className="mb-1 flex items-baseline justify-between gap-3 text-[length:var(--fs-meta)] text-t3">
                  <span>{editorFont}</span>
                  <span>{editorFontSize}px</span>
                </div>
                {/* One sample for both controls above it: the typeface and the
                    size it will render at. */}
                <div
                  aria-hidden="true"
                  className="leading-[1.7] text-t1"
                  style={{ fontFamily: editorFontStack(editorFont), fontSize: `${editorFontSize}px` }}
                >
                  <div>{'const greeting = "Hello, Folyn";'}</div>
                  <div className="text-t2">{'// 0O 1lI| <> {} [] () => 42'}</div>
                  <div className="text-t2">{'中文示例：中英文宽度对比'}</div>
                </div>
              </div>
            </div>
            <div className="tr">
              <div className="tr-info">
                <div id="tab-size-label" className="text-[length:var(--fs-row)] font-semibold text-t1 mb-1">{t('settings:editor.tabSize.label')}</div>
              </div>
              {/* Two options only — a menu would hide one of them behind a click. */}
              <div role="group" aria-labelledby="tab-size-label" className="flex gap-1">
                {[2, 4].map((size) => (
                  <button
                    key={size}
                    type="button"
                    aria-pressed={tabSize === size}
                    onClick={() => setTabSize(size)}
                    className={`py-[5px] px-3 rounded-md text-[length:var(--fs-meta)] font-ui cursor-pointer border transition-all duration-100 ${tabSize === size ? 'border-acc bg-accdim text-acc' : 'border-brd bg-surf text-t2 hover:bg-hov hover:text-t1'}`}
                  >{t(`settings:editor.tabSize.${size}`)}</button>
                ))}
              </div>
            </div>
            <div className="tr">
              <div className="tr-info">
                <div className="text-[length:var(--fs-row)] font-semibold text-t1 mb-1">{t('settings:editor.codeTheme.label')}</div>
                <p className="text-[length:var(--fs-desc)] text-t3 m-0 leading-relaxed">{t('settings:editor.codeTheme.description')}</p>
              </div>
              <Select
                aria-label={t('settings:editor.codeTheme.label')}
                className="max-w-[180px]"
                value={codeTheme}
                onChange={(v) => setCodeTheme(v as typeof codeTheme)}
                options={THEMES.map((th) => ({ value: th.id, label: t(`settings:editor.codeTheme.${th.labelKey}`) }))}
              />
            </div>
            {/* Live sample: theme CSS is scoped to [data-code-theme] on <html>,
                so this block recolours the moment the select changes. */}
            <div className="tr tr-col">
              <div
                role="img"
                aria-label={t('settings:editor.codeTheme.label')}
                className="w-full overflow-hidden rounded-lg border border-brd bg-surf2"
              >
                {/* `hljs` sits on the <pre> so the theme background fills the
                    whole panel (themes paint `.hljs`, not the child code). */}
                <pre className="hljs m-0 overflow-x-auto px-3 py-2.5 font-mono text-[length:var(--fs-desc)] leading-[1.7]">
                  <code aria-hidden="true">
<span className="hljs-comment">{'// 主题预览 · theme preview'}</span>{'\n'}
<span className="hljs-keyword">export function</span> <span className="hljs-title">greet</span>(<span className="hljs-params">name</span>) {'{'}{'\n'}
{'  '}<span className="hljs-keyword">const</span> message = <span className="hljs-string">{'`Hello, ${name}`'}</span>;{'\n'}
{'  '}<span className="hljs-built_in">console</span>.<span className="hljs-title">log</span>(message, <span className="hljs-number">42</span>);{'\n'}
{'}'}
                  </code>
                </pre>
              </div>
            </div>
            <div className="tr"><div className="tr-info"><div className="text-[length:var(--fs-row)] font-semibold text-t1 mb-1">{t('settings:editor.showLineNumbers.label')}</div><p className="text-[length:var(--fs-desc)] text-t3 m-0 leading-relaxed">{t('settings:editor.showLineNumbers.description')}</p></div><Toggle label={t('settings:editor.showLineNumbers.label')} value={showLineNumbers} onChange={(v) => setShowLineNumbers(v)} /></div>
            <div className="tr"><div className="tr-info"><div className="text-[length:var(--fs-row)] font-semibold text-t1 mb-1">{t('settings:editor.autoSave.label')}</div><p className="text-[length:var(--fs-desc)] text-t3 m-0 leading-relaxed">{t('settings:editor.autoSave.description')}</p></div><Toggle label={t('settings:editor.autoSave.label')} value={autoSave} onChange={(v) => setAutoSave(v)} /></div>
            <div className="tr"><div className="tr-info"><div className="text-[length:var(--fs-row)] font-semibold text-t1 mb-1">{t('settings:editor.markdownLiveMode.label')}</div><p className="text-[length:var(--fs-desc)] text-t3 m-0 leading-relaxed">{t('settings:editor.markdownLiveMode.description')}</p></div><Toggle label={t('settings:editor.markdownLiveMode.label')} value={enableMarkdownLiveMode} onChange={(v) => setEnableMarkdownLiveMode(v)} /></div>
            <div className="tr"><div className="tr-info"><div className="text-[length:var(--fs-row)] font-semibold text-t1 mb-1">{t('settings:editor.markdownSplitMode.label')}</div><p className="text-[length:var(--fs-desc)] text-t3 m-0 leading-relaxed">{t('settings:editor.markdownSplitMode.description')}</p></div><Toggle label={t('settings:editor.markdownSplitMode.label')} value={enableMarkdownSplitMode} onChange={(v) => setEnableMarkdownSplitMode(v)} /></div>
            <div className="tr">
              <div className="tr-info">
                <div id="reading-width-label" className="text-[length:var(--fs-row)] font-semibold text-t1 mb-1">{t('settings:editor.readingWidth.label')}</div>
                <p className="text-[length:var(--fs-desc)] text-t3 m-0 leading-relaxed">{t('settings:editor.readingWidth.description')}</p>
              </div>
              <div role="group" aria-labelledby="reading-width-label" className="flex gap-1">
                {READING_WIDTH_PRESETS.map((preset) => (
                  <button
                    key={preset.value}
                    type="button"
                    aria-pressed={readingWidth === preset.value}
                    onClick={() => setReadingWidth(preset.value)}
                    className={`py-[5px] px-3 rounded-md text-[length:var(--fs-meta)] font-ui cursor-pointer border transition-all duration-100 ${readingWidth === preset.value ? 'border-acc bg-accdim text-acc' : 'border-brd bg-surf text-t2 hover:bg-hov hover:text-t1'}`}
                  >{t(preset.labelKey)}</button>
                ))}
              </div>
            </div>
            <div className="tr">
              <div className="tr-info">
                <div id="link-open-mode-label" className="text-[length:var(--fs-row)] font-semibold text-t1 m-0 mb-1">{t('settings:editor.linkOpenMode.label')}</div>
                <p className="text-[length:var(--fs-desc)] text-t3 m-0 leading-relaxed">{t('settings:editor.linkOpenMode.description')}</p>
              </div>
              <div role="group" aria-labelledby="link-open-mode-label" className="flex gap-1">
                <button
                  type="button"
                  aria-pressed={linkOpenMode === 'external'}
                  className={`py-[5px] px-3 rounded-md text-[length:var(--fs-meta)] font-ui cursor-pointer border transition-all duration-100 ${linkOpenMode === 'external' ? 'border-acc bg-accdim text-acc' : 'border-brd bg-surf text-t2 hover:bg-hov hover:text-t1'}`}
                  onClick={() => setLinkOpenMode('external')}
                >{t('settings:editor.linkOpenMode.external')}</button>
                <button
                  type="button"
                  aria-pressed={linkOpenMode === 'internal'}
                  className={`py-[5px] px-3 rounded-md text-[length:var(--fs-meta)] font-ui cursor-pointer border transition-all duration-100 ${linkOpenMode === 'internal' ? 'border-acc bg-accdim text-acc' : 'border-brd bg-surf text-t2 hover:bg-hov hover:text-t1'}`}
                  onClick={() => setLinkOpenMode('internal')}
                >{t('settings:editor.linkOpenMode.internal')}</button>
              </div>
            </div>
            <ScriptRuntimesSettings />
          </div>
        )}

        {/* -- 快捷键 -- */}
        {settingsTab === 'shortcuts' && (
          <div className="mb-8">
            <div className="border-b border-brd2 pb-3">
              <h1 className="m-0 text-[length:var(--fs-title)] font-bold tracking-[-0.01em] text-t1">{t('settings:shortcuts.title')}</h1>
              <p className="m-0 mt-1 text-[length:var(--fs-desc)] leading-relaxed text-t3">{t('settings:shortcuts.description')}</p>
            </div>

            {EDITING_SHORTCUT_IDS.length > 0 && (
              <>
                <ShortcutGroupLabel label={t('settings:shortcuts.groups.editing')} />
                <div className="grid grid-cols-1 gap-x-10 lg:grid-cols-2">
                  {EDITING_SHORTCUT_IDS.map((id) => {
                    const shortcut = shortsById.get(id);
                    return shortcut ? (
                      <div className="flex min-h-[30px] items-center justify-between gap-3 border-b border-brd" key={id}>
                        <span className="truncate text-[length:var(--fs-desc)] text-t1">
                          {t(`settings:shortcuts.items.${id}`, { defaultValue: shortcut.name })}
                        </span>
                        <ShortcutEditor shortcutId={id} currentKeys={shortcut.keys} />
                      </div>
                    ) : null;
                  })}
                </div>
              </>
            )}

            <ShortcutGroupLabel label={t('settings:shortcuts.groups.viewing')} />
            <div className="grid grid-cols-1 gap-x-10 lg:grid-cols-2">
              {VIEW_SHORTCUT_IDS.map((id) => {
                const shortcut = shortsById.get(id);
                return shortcut ? (
                  <div className="flex min-h-[30px] items-center justify-between gap-3 border-b border-brd" key={id}>
                    <span className="truncate text-[length:var(--fs-desc)] text-t1">
                      {t(`settings:shortcuts.items.${id}`, { defaultValue: shortcut.name })}
                    </span>
                    <ShortcutEditor shortcutId={id} currentKeys={shortcut.keys} />
                  </div>
                ) : null;
              })}
            </div>

            <ShortcutGroupLabel label={t('settings:shortcuts.groups.global')} />
            <div className="grid grid-cols-1 gap-x-10 lg:grid-cols-2">
              {GLOBAL_SHORTCUT_IDS.map((id) => {
                const shortcut = shortsById.get(id);
                return shortcut ? (
                  <div className="flex min-h-[30px] items-center justify-between gap-3 border-b border-brd" key={id}>
                    <span className="truncate text-[length:var(--fs-desc)] text-t1">
                      {t(`settings:shortcuts.items.${id}`, { defaultValue: shortcut.name })}
                    </span>
                    <ShortcutEditor shortcutId={id} currentKeys={shortcut.keys} />
                  </div>
                ) : null;
              })}
              {/* Voice global hotkey lives in voiceStore (accelerator string
                  keyshape, OS-registered via voice_set_global_hotkey). Shown
                  here so users see all global hotkeys in one place. */}
              <div className="flex min-h-[30px] items-center justify-between gap-3 border-b border-brd">
                <span className="truncate text-[length:var(--fs-desc)] text-t1">{t('settings:voice.globalHotkey.label')}</span>
                <VoiceHotkeyRecorder />
              </div>
            </div>

            {otherShortcuts.length > 0 && (
              <>
                <ShortcutGroupLabel label={t('settings:shortcuts.groups.other')} />
                <div className="grid grid-cols-1 gap-x-10 lg:grid-cols-2">
                  {otherShortcuts.map((shortcut) => (
                    <div className="flex min-h-[30px] items-center justify-between gap-3 border-b border-brd" key={shortcut.id}>
                      <span className="truncate text-[length:var(--fs-desc)] text-t1">
                        {t(`settings:shortcuts.items.${shortcut.id}`, { defaultValue: shortcut.name })}
                      </span>
                      <ShortcutEditor shortcutId={shortcut.id} currentKeys={shortcut.keys} />
                    </div>
                  ))}
                </div>
              </>
            )}

            {/* Application-level shortcuts — handled at the document level in
                App.tsx and not rebindable yet. Kept visually distinct from the
                editable rows: muted keycaps, lock glyph, and a section label,
                so a click that does nothing is not read as a broken control. */}
            <ShortcutGroupLabel label={t('settings:shortcuts.sections.fixed')} hint={t('settings:shortcuts.fixedHint')} />
            <div className="grid grid-cols-1 gap-x-10 lg:grid-cols-2">
              {APP_SHORTCUTS.map((sc) => (
                <div className="flex min-h-[30px] items-center justify-between gap-3 border-b border-brd" key={sc.id}>
                  <span className="flex min-w-0 items-center gap-1.5 text-[length:var(--fs-desc)] text-t2">
                    <Lock size={10} className="shrink-0 text-t3" aria-hidden="true" />
                    <span className="truncate">{t(`settings:shortcuts.appItems.${sc.id}`)}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-[3px]" aria-readonly="true">
                    {sc.keys.map((k, i) => (
                      <span key={i} className="flex items-center gap-[3px]">
                        {i > 0 && <span className="text-[length:var(--fs-meta)] text-t3">+</span>}
                        <span className="key rounded border border-brd2 bg-surf px-1.5 py-0.5 font-mono text-[length:var(--fs-meta)] text-t3">{k}</span>
                      </span>
                    ))}
                  </span>
                </div>
              ))}
            </div>

            <div className="mt-4 flex gap-2">
              {resetArmed ? (
                <>
                  <button type="button" className="btn btn-g btn-sm text-[var(--red)]" onClick={handleReset}>{t('settings:shortcuts.resetConfirm')}</button>
                  <button type="button" className="btn btn-g btn-sm" onClick={() => setResetArmed(false)}>{t('common:cancel')}</button>
                </>
              ) : (
                <button type="button" className="btn btn-g btn-sm" onClick={() => setResetArmed(true)}>{t('settings:shortcuts.reset')}</button>
              )}
            </div>
          </div>
        )}

        {/* -- CLI 工具 -- */}
        {settingsTab === 'cli' && (
          <CliSettings />
        )}

        {/* -- 模型服务 -- */}
        {settingsTab === 'models' && (
          <ModelServicesSettings />
        )}

        {/* -- 文件模板 -- */}
        {/* -- 语音输入 -- */}
        {settingsTab === 'voice' && (
          <VoiceSettings />
        )}

        {settingsTab === 'templates' && (
          <FileTemplatesSettings />
        )}

        {/* -- 桌宠 -- */}
        {settingsTab === 'pet' && (
          <PetSettings />
        )}

        {/* -- 通知 -- */}
        {settingsTab === 'notifications' && (
          <NotificationsSettings />
        )}

        {/* -- 插件 -- */}
        {settingsTab === 'extensions' && (
          <ExtensionsSettings />
        )}

        {/* -- 存储与分享 -- */}
        {settingsTab === 'storage' && (
          <StorageSharingSettings />
        )}

        </div>
      </div>
    </div>
  );
}
