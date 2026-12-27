import type { ReactNode } from 'react';
import type { SettingsTab } from '@/store/navStore';
import { Monitor, SquarePen, Keyboard, FileText, PawPrint, Bell, Puzzle, Sparkles, Mic, Terminal, CloudCog } from 'lucide-react';

/**
 * Shared presentational primitives used across the settings tabs
 * (`pages/SettingsPage.tsx` shell + every `components/settings/*Settings.tsx`).
 * Kept here so the shell and the per-tab files don't reach back into the
 * god-file for `Toggle` / nav layout — they import from this module instead.
 */

/**
 * Switch. A real <button> so it is reachable by Tab, announced with its
 * on/off state, and toggled by Space/Enter — the track is only paint.
 *
 * The rail is `--sw-off` (≥3:1 against the panel in both themes) so the
 * control boundary survives the dark theme, where the previous `--brd2`
 * track was 1.4:1. State is carried by the knob position as well as color.
 */
export function Toggle({ value, onChange, label, disabled }: { disabled?: boolean; value: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      disabled={disabled}
      aria-checked={value}
      aria-label={label}
      onClick={() => onChange(!value)}
      className={`sw2 disabled:opacity-30 disabled:cursor-not-allowed w-9 h-5 shrink-0 rounded-[10px] cursor-pointer relative transition-[background] duration-200 border-0 p-0 after:content-[''] after:absolute after:left-0 after:right-0 after:-top-[2px] after:-bottom-[2px] ${value ? 'bg-acc' : 'bg-[var(--sw-off)]'}`}
    >
      <span className={`absolute w-4 h-4 rounded-full bg-white top-0.5 left-0.5 transition-transform duration-200 ${value ? 'translate-x-4' : ''}`} />
    </button>
  );
}

export const NAV_GROUPS: { labelKey: string; items: { id: SettingsTab; icon: ReactNode; nameKey: string }[] }[] = [
  { labelKey: 'settings:groups.workspace', items: [
    { id: 'appearance', icon: <Monitor size={14} />, nameKey: 'settings:tabs.appearance' },
    { id: 'editor', icon: <SquarePen size={14} />, nameKey: 'settings:tabs.editor' },
    { id: 'shortcuts', icon: <Keyboard size={14} />, nameKey: 'settings:tabs.shortcuts' },
    { id: 'templates', icon: <FileText size={14} />, nameKey: 'settings:tabs.templates' },
  ]},
  { labelKey: 'settings:groups.integrations', items: [
    { id: 'extensions', icon: <Puzzle size={14} />, nameKey: 'settings:tabs.extensions' },
    { id: 'storage', icon: <CloudCog size={14} />, nameKey: 'settings:tabs.storage' },
    { id: 'cli', icon: <Terminal size={14} />, nameKey: 'settings:tabs.cli' },
    { id: 'models', icon: <Sparkles size={14} />, nameKey: 'settings:tabs.models' },
    { id: 'voice', icon: <Mic size={14} />, nameKey: 'settings:tabs.voice' },
  ]},
  { labelKey: 'settings:groups.app', items: [
    { id: 'notifications', icon: <Bell size={14} />, nameKey: 'settings:tabs.notifications' },
    { id: 'pet', icon: <PawPrint size={14} />, nameKey: 'settings:tabs.pet' },
  ]},
];

/** Section heading inside the settings shell and its panels. */
export function SectionHeader({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-2 mb-3 mt-6">
      <div className="w-[3px] h-[13px] rounded-full bg-t2" />
      <h2 className="text-[length:var(--fs-sub)] font-bold text-t1 m-0 tracking-[-0.005em]">{label}</h2>
    </div>
  );
}
