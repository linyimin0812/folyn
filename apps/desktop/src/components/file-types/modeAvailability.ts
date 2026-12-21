import type { PresentationModeId, PresentationModeRegistration } from './types';

/** User preferences that gate provider modes. Kept as a plain value so tests
 *  and callers outside React can resolve modes without touching the store. */
export interface ModeAvailability {
  markdownLive: boolean;
  markdownSplit: boolean;
}

/** Whether a provider mode is currently available to the user. Only the
 *  Markdown live and split modes are configurable; every other mode stays on. */
export function isModeAvailable(
  providerId: string | undefined,
  modeId: PresentationModeId,
  availability: ModeAvailability,
): boolean {
  if (providerId !== 'markdown') return true;
  if (modeId === 'live') return availability.markdownLive;
  if (modeId === 'split') return availability.markdownSplit;
  return true;
}

/** Visible, available mode ids in declaration order. */
export function resolveSupportedModes(
  handler: { id: string; modes: PresentationModeRegistration[] } | undefined,
  availability: ModeAvailability,
): PresentationModeId[] {
  if (!handler) return [];
  return handler.modes
    .filter((m) => !m.hidden && isModeAvailable(handler.id, m.id, availability))
    .map((m) => m.id);
}
