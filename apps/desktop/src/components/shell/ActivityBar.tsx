/**
 * Activity bar — the vertical icon strip on the far left of the editor.
 *
 * Panel buttons are data-driven from {@link useVisiblePanels}
 * (`useFeaturePanelStore`). The first visible panel (Files in production) is
 * pinned to the top; the remaining panels, extension pages, and the built-in
 * activity / translation page-nav buttons form one drag-reorderable group.
 * Their persisted order (`appearanceStore.activityBarOrder`) wins over the
 * default declaration/registration order, so new entries land at the end.
 *
 * Extension full pages (`contributes.pages[]`) are data-driven from
 * {@link useVisiblePages} (`extensionPageStore`, nav id `ext:<extId>.<pageId>`).
 * The native activity page (design §7.1) and translation are page-nav buttons
 * too. Git (conditional) and Settings stay pinned to the bottom.
 *
 * Drag sorting: a 5px vertical threshold keeps plain clicks intact. While
 * dragging, the entry is reordered live for feedback; releasing commits the
 * order to the persisted appearance slice. The click synthesized after a
 * drag is swallowed so releasing over a neighbour never activates it.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Activity, Settings } from 'lucide-react';
import { useNavStore } from '@/store/navStore';
import { useVisiblePanels } from '@/store/featurePanelStore';
import { useVisiblePages } from '@/store/extensionPageStore';
import { useVaultStore } from '@/store/vaultStore';
import { useAppearanceStore } from '@/store/appearanceStore';
import { useTranslation } from 'react-i18next';
import { GitPanel } from '@/components/git/GitPanel';
import githubIcon from '@/assets/icons/github.svg';
import { TranslationIcon } from '@/components/icons/TranslationIcon';

/**
 * Active panel id. Widened to `string` in PR2 — extension panels contribute
 * arbitrary ids (the old `'files'|'calendar'` union
 * is no longer adequate). The built-in ids remain reserved.
 */
export type ActivityPanel = string;

interface ActivityBarProps {
  /** The currently active panel id (mirrors featurePanelStore / editorStore). */
  activePanel: ActivityPanel;
  /** Click handler for panel buttons. Page-nav buttons use navStore directly. */
  onPanelChange: (panel: ActivityPanel) => void;
}

interface ActivityNavItem {
  /** Stable key used in the persisted order (`panel:<id>`, `page:<id>`,
   *  or the built-in `activity` / `translation` keys). */
  key: string;
  title: string;
  icon: ReactNode;
  badge?: string;
  active: boolean;
  onClick: () => void;
}

const DRAG_THRESHOLD_PX = 5;

export function ActivityBar({ activePanel, onPanelChange }: ActivityBarProps) {
  const { t } = useTranslation();
  const setCurrentPage = useNavStore((s) => s.setCurrentPage);
  const currentPage = useNavStore((s) => s.currentPage);
  const currentVault = useVaultStore((s) => s.currentVault);
  const enableTranslationPanel = useAppearanceStore((s) => s.enableTranslationPanel);
  const enableActivityPanel = useAppearanceStore((s) => s.enableActivityPanel);
  const activityBarOrder = useAppearanceStore((s) => s.activityBarOrder);
  const setActivityBarOrder = useAppearanceStore((s) => s.setActivityBarOrder);
  const [gitOpen, setGitOpen] = useState(false);

  // Git icon only for GitHub-type vaults (clone-backed local git repo).
  const isGithubVault = currentVault?.providerType === 'github';

  const onTranslation = currentPage === 'translation';
  const onActivity = currentPage === 'activity';
  const onPage = onActivity || onTranslation || currentPage.startsWith('ext:');

  // Visible panels sorted by (order, registration seq). The store selector
  // returns a useShallow-stabilized array — re-renders only on real content
  // change. Files is the first entry (order=0); we slice it off and render it
  // at the very top of the bar.
  const visiblePanels = useVisiblePanels();
  const [filesPanel, ...restPanels] = visiblePanels;

  // Extension full pages (contributes.pages[]), rendered in the reorderable
  // group with the remaining panels.
  const visiblePages = useVisiblePages();

  const navItems = useMemo<ActivityNavItem[]>(() => {
    const items: ActivityNavItem[] = [];
    if (enableActivityPanel) {
      items.push({
        key: 'activity',
        title: t('shell:nav.activity'),
        icon: <Activity size={16} />,
        active: onActivity,
        onClick: () => setCurrentPage('activity'),
      });
    }
    if (enableTranslationPanel) {
      items.push({
        key: 'translation',
        title: t('shell:nav.translation'),
        icon: <TranslationIcon size={14} active={onTranslation} />,
        active: onTranslation,
        onClick: () => setCurrentPage('translation'),
      });
    }
    for (const p of visiblePages) {
      items.push({
        key: `page:${p.id}`,
        title: p.title,
        icon: p.icon,
        badge: p.badge ? String(p.badge > 99 ? '99+' : p.badge) : undefined,
        active: currentPage === p.id,
        onClick: () => setCurrentPage(p.id),
      });
    }
    for (const p of restPanels) {
      items.push({
        key: `panel:${p.id}`,
        title: p.title,
        icon: p.icon,
        badge: p.badge !== undefined && p.badge !== '' ? String(p.badge) : undefined,
        active: !onPage && activePanel === p.id,
        onClick: () => onPanelChange(p.id),
      });
    }
    return items;
  }, [
    enableActivityPanel,
    enableTranslationPanel,
    onActivity,
    onTranslation,
    onPage,
    activePanel,
    currentPage,
    visiblePages,
    restPanels,
    setCurrentPage,
    onPanelChange,
    t,
  ]);

  // Live drag preview (null when not dragging). The persisted order is the
  // fallback; entries absent from it keep their default relative order after
  // the ones that do have a position.
  const [dragOrder, setDragOrder] = useState<string[] | null>(null);
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const orderedNavItems = useMemo(() => {
    const order = dragOrder ?? activityBarOrder;
    if (!order || order.length === 0) return navItems;
    const positions = new Map(order.map((key, index) => [key, index]));
    return navItems
      .map((item, defaultIndex) => ({ item, defaultIndex }))
      .sort((a, b) => {
        const ai = positions.get(a.item.key);
        const bi = positions.get(b.item.key);
        if (ai !== undefined && bi !== undefined) return ai - bi;
        if (ai !== undefined) return -1;
        if (bi !== undefined) return 1;
        return a.defaultIndex - b.defaultIndex;
      })
      .map((entry) => entry.item);
  }, [navItems, dragOrder, activityBarOrder]);

  const barRef = useRef<HTMLDivElement>(null);
  const dragStateRef = useRef<{
    key: string;
    startY: number;
    active: boolean;
    order: string[];
  } | null>(null);
  const suppressClickCleanupRef = useRef<(() => void) | null>(null);

  const handleNavMouseDown = (e: React.MouseEvent, key: string) => {
    if (e.button !== 0) return;
    dragStateRef.current = {
      key,
      startY: e.clientY,
      active: false,
      order: orderedNavItems.map((item) => item.key),
    };
  };

  useEffect(() => {
    const finishDrag = (commit: boolean) => {
      const state = dragStateRef.current;
      if (!state) return;
      dragStateRef.current = null;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      setDraggingKey(null);
      setDragOrder(null);
      if (!state.active) return;
      if (commit) setActivityBarOrder(state.order);

      // Swallow the click the browser synthesizes after the drag gesture.
      suppressClickCleanupRef.current?.();
      const swallow = (event: MouseEvent) => {
        event.preventDefault();
        event.stopPropagation();
        cleanup();
      };
      const timer = setTimeout(cleanup, 0);
      function cleanup() {
        document.removeEventListener('click', swallow, true);
        clearTimeout(timer);
        suppressClickCleanupRef.current = null;
      }
      document.addEventListener('click', swallow, true);
      suppressClickCleanupRef.current = cleanup;
    };

    const handleMouseMove = (e: MouseEvent) => {
      const state = dragStateRef.current;
      if (!state) return;
      if (!state.active) {
        if (Math.abs(e.clientY - state.startY) < DRAG_THRESHOLD_PX) return;
        state.active = true;
        setDraggingKey(state.key);
        document.body.style.cursor = 'grabbing';
        document.body.style.userSelect = 'none';
      }

      const buttons = Array.from(
        barRef.current?.querySelectorAll<HTMLElement>('[data-activity-key]') ?? [],
      );
      if (buttons.length === 0) return;

      const without = state.order.filter((key) => key !== state.key);
      let insertAt = without.length;
      for (const key of state.order) {
        if (key === state.key) continue;
        const el = buttons.find((b) => b.dataset.activityKey === key);
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        if (e.clientY < rect.top + rect.height / 2) {
          insertAt = without.indexOf(key);
          break;
        }
      }
      if (insertAt < 0) insertAt = 0;
      const next = [...without];
      next.splice(insertAt, 0, state.key);
      if (next.join('\u0000') !== state.order.join('\u0000')) {
        state.order = next;
        setDragOrder(next);
      }
    };

    const handleMouseUp = () => finishDrag(true);
    const handleBlur = () => finishDrag(false);

    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);
    window.addEventListener('blur', handleBlur);
    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
      window.removeEventListener('blur', handleBlur);
      suppressClickCleanupRef.current?.();
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
  }, [setActivityBarOrder]);

  // Fixed first panel (Files in production). Not part of the persisted order.
  const renderPanelButton = (p: typeof filesPanel) => (
    <button
      key={p.id}
      className={`activity-icon ${!onPage && activePanel === p.id ? 'active' : ''}`}
      onClick={() => onPanelChange(p.id)}
      title={p.title}
    >
      {p.icon}
      {p.badge !== undefined && p.badge !== '' && (
        <span
          style={{
            position: 'absolute',
            top: 2,
            right: 2,
            minWidth: 12,
            height: 12,
            padding: '0 2px',
            borderRadius: 6,
            background: 'var(--acc, #6366f1)',
            color: '#fff',
            fontSize: 9,
            lineHeight: '12px',
            textAlign: 'center',
            pointerEvents: 'none',
          }}
        >
          {p.badge}
        </span>
      )}
    </button>
  );

  const renderNavButton = (item: ActivityNavItem) => (
    <button
      key={item.key}
      data-activity-key={item.key}
      className={`activity-icon ${item.active ? 'active' : ''}${draggingKey === item.key ? ' dragging' : ''}`}
      onClick={item.onClick}
      onMouseDown={(e) => handleNavMouseDown(e, item.key)}
      title={item.title}
    >
      {item.icon}
      {item.badge !== undefined && (
        <span
          style={{
            position: 'absolute',
            top: 2,
            right: 2,
            minWidth: 12,
            height: 12,
            padding: '0 2px',
            borderRadius: 6,
            background: 'var(--acc, #6366f1)',
            color: '#fff',
            fontSize: 9,
            lineHeight: '12px',
            textAlign: 'center',
            pointerEvents: 'none',
          }}
        >
          {item.badge}
        </span>
      )}
    </button>
  );

  return (
    <div className="activity-bar" ref={barRef}>
      {filesPanel && renderPanelButton(filesPanel)}

      {orderedNavItems.map(renderNavButton)}

      <div className="flex-1" />

      {isGithubVault && (
        <>
          <button
            className="activity-icon"
            onClick={() => setGitOpen(true)}
            title={t('shell:nav.git')}
          >
            <img src={githubIcon} alt="" width="14" height="14" />
          </button>
          {gitOpen && <GitPanel onClose={() => setGitOpen(false)} />}
        </>
      )}

      <button
        className="activity-icon"
        onClick={() => setCurrentPage('settings')}
        title={t('shell:nav.settings')}
      >
        <Settings size={16} />
      </button>
    </div>
  );
}
