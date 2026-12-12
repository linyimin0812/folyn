import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check } from 'lucide-react';

/**
 * Select — the settings dropdown.
 *
 * The native `<select>` popup is drawn by the OS: on macOS it is a light,
 * system-font menu that ignores the app's dark theme and its type scale, and
 * it cannot be styled. This is a small listbox built on the existing
 * `.settings-select` trigger look: same trigger, but the menu is ours.
 *
 * Keyboard follows the ARIA combobox/listbox pattern: Up/Down/Home/End move
 * the active option, Enter/Space commit, Esc closes and returns focus to the
 * trigger, type-ahead jumps by label. The menu is portalled so it is never
 * clipped by the settings scroll container, and closes on outside press,
 * scroll or resize instead of drifting away from its trigger.
 */

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  'aria-label'?: string;
  /** Extra classes for the trigger (width constraints live here). */
  className?: string;
  disabled?: boolean;
  /** Menu max height; viewport space wins if smaller. */
  maxMenuHeight?: number;
}

const GAP = 4;
const VIEWPORT_PAD = 8;

export function Select({
  value,
  onChange,
  options,
  'aria-label': ariaLabel,
  className,
  disabled,
  maxMenuHeight = 280,
}: SelectProps) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [rect, setRect] = useState<{ left: number; top: number; width: number; maxHeight: number; above: boolean } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const typeahead = useRef<{ buffer: string; timer: number | null }>({ buffer: '', timer: null });
  const listId = useId();

  const selectedIndex = options.findIndex((option) => option.value === value);
  const selectedLabel = selectedIndex >= 0 ? options[selectedIndex].label : '';

  const close = useCallback((focusTrigger = false) => {
    setOpen(false);
    setRect(null);
    if (focusTrigger) triggerRef.current?.focus();
  }, []);

  const openMenu = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger || disabled) return;
    const box = trigger.getBoundingClientRect();
    const spaceBelow = window.innerHeight - box.bottom - VIEWPORT_PAD - GAP;
    const spaceAbove = box.top - VIEWPORT_PAD - GAP;
    const above = spaceBelow < Math.min(maxMenuHeight, 160) && spaceAbove > spaceBelow;
    const available = Math.max(80, above ? spaceAbove : spaceBelow);
    setRect({
      left: Math.min(box.left, window.innerWidth - box.width - VIEWPORT_PAD),
      top: above ? Math.max(VIEWPORT_PAD, box.top - GAP - Math.min(maxMenuHeight, available)) : box.bottom + GAP,
      width: box.width,
      maxHeight: Math.min(maxMenuHeight, available),
      above,
    });
    setActive(selectedIndex >= 0 ? selectedIndex : 0);
    setOpen(true);
  }, [disabled, maxMenuHeight, selectedIndex]);

  const choose = useCallback((option: SelectOption) => {
    if (option.disabled) return;
    onChange(option.value);
    close(true);
  }, [onChange, close]);

  const move = useCallback((delta: number) => {
    setActive((current) => {
      if (options.length === 0) return -1;
      let next = current;
      for (let step = 0; step < options.length; step += 1) {
        next = (next + delta + options.length) % options.length;
        if (!options[next].disabled) return next;
      }
      return current;
    });
  }, [options]);

  // Focus the listbox and keep the active option visible.
  useLayoutEffect(() => {
    if (!open) return;
    listRef.current?.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    if (!open || active < 0) return;
    const option = document.getElementById(`${listId}-${active}`);
    option?.scrollIntoView({ block: 'nearest' });
  }, [active, open, listId]);

  // Outside press / scroll / resize close the menu so it cannot detach.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (listRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      close();
    };
    const onScrollOrResize = (event: Event) => {
      // Scrolling inside the menu must not close it; only the page moving
      // under the trigger should.
      const target = event.target as Node | null;
      if (target && listRef.current?.contains(target)) return;
      close();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize, false);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [open, close]);

  const onListKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown') { event.preventDefault(); move(1); return; }
    if (event.key === 'ArrowUp') { event.preventDefault(); move(-1); return; }
    if (event.key === 'Home') { event.preventDefault(); setActive(0); return; }
    if (event.key === 'End') { event.preventDefault(); setActive(options.length - 1); return; }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (active >= 0) choose(options[active]);
      return;
    }
    if (event.key === 'Escape') { event.preventDefault(); close(true); return; }
    if (event.key === 'Tab') {
      // Hand focus back to the trigger, then let Tab continue from there —
      // without this, Tab would start from the portalled list at body end.
      close();
      triggerRef.current?.focus();
      return;
    }
    // Type-ahead: match by label prefix, reset the buffer after a pause.
    if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const state = typeahead.current;
      state.buffer += event.key.toLowerCase();
      if (state.timer) window.clearTimeout(state.timer);
      state.timer = window.setTimeout(() => { state.buffer = ''; }, 500);
      const match = options.findIndex((option) => option.label.toLowerCase().startsWith(state.buffer));
      if (match >= 0) setActive(match);
    }
  };

  const onTriggerKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      openMenu();
    }
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`settings-select sel-trigger ${className ?? ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => (open ? close(true) : openMenu())}
        onKeyDown={onTriggerKeyDown}
      >
        <span className="truncate">{selectedLabel}</span>
      </button>

      {open && rect && createPortal(
        <div
          ref={listRef}
          id={listId}
          role="listbox"
          tabIndex={-1}
          aria-label={ariaLabel}
          aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
          onKeyDown={onListKeyDown}
          className={`sel-menu ${rect.above ? 'sel-menu-above' : ''}`}
          style={{ left: rect.left, top: rect.top, width: rect.width, maxHeight: rect.maxHeight }}
        >
          {options.map((option, index) => {
            const isSelected = option.value === value;
            return (
              <div
                key={option.value}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={isSelected}
                aria-disabled={option.disabled || undefined}
                className={`sel-option ${index === active ? 'is-active' : ''} ${isSelected ? 'is-selected' : ''}`}
                onPointerDown={(event) => { event.preventDefault(); choose(option); }}
                onPointerMove={() => { if (index !== active && !option.disabled) setActive(index); }}
              >
                <span className="truncate">{option.label}</span>
                {isSelected && <Check size={12} aria-hidden="true" className="shrink-0 text-acc" />}
              </div>
            );
          })}
        </div>,
        document.body,
      )}
    </>
  );
}
