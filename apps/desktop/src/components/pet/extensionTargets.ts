import type { ExtensionOpenMode, ExtensionRow } from '@/store/extensionStore';
import { isMacPlatform } from '@/utils/shellSidecar';
import type { ExtensionOpenTarget } from './PetContextMenu';

export function extensionMode(id: string, row?: ExtensionRow): ExtensionOpenMode | undefined {
  if (id === 'builtin:translation') return 'both';
  if (id === 'builtin:inbox') return 'popup';
  return row?.builtin ? 'main' : row?.openMode;
}

export function extensionTarget(
  mode: ExtensionOpenMode | undefined,
  preferMain: boolean,
): ExtensionOpenTarget | undefined {
  if (mode === 'both') return preferMain ? 'main' : 'popup';
  return mode;
}

export function mainModifier(event: { metaKey: boolean; ctrlKey: boolean }): boolean {
  return isMacPlatform() ? event.metaKey : event.ctrlKey;
}

export const mainModifierLabel = isMacPlatform() ? '⌘' : 'Ctrl';
