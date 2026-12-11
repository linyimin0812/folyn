import { LogicalPosition, LogicalSize, PhysicalPosition, PhysicalSize, Position, Size } from '@tauri-apps/api/dpi';
import { getPetCursorContext } from './petCursor';
import { isMacPlatform } from '@/utils/shellSidecar';
import {
  computePanelPosition,
  computeCenteredPanelPosition,
  resolvePanelWidth,
  PET_PANEL_COMPACT_HEIGHT,
} from './petPosition';

/**
 * Pet-panel window control — open/toggle/frame logic for the `pet-panel`
 * quick-action window. Extracted from PetApp.tsx so the panel-open paths
 * (mascot click + global shortcut) live next to each other and cannot drift.
 */

interface PetCursorProbeResult {
  cursor_x: number;
  cursor_y: number;
  window_x: number;
  window_y: number;
  main_fullscreen: boolean;
}

/** Raw `pet_get_work_area` invoke result (logical on macOS, physical
 *  elsewhere — see the unit-boundary notes at each call site). */
export interface PetWorkAreaResult {
  x: number;
  y: number;
  width: number;
  height: number;
  scale_factor: number;
}

/**
 * Resolve the frame an OPEN lands on: the saved WIDTH × the fixed launcher
 * height (`PET_PANEL_COMPACT_HEIGHT`). The panel has exactly ONE body state
 * now — chat opens the `extension-tool-panel` popup as `builtin:ai-chat` — so
 * the height is a layout constant and only the width is a user choice (the
 * window is resizable, and the panel's persist poll writes the width).
 *
 * Position math uses THIS frame, so the popup attaches to the pet corner at
 * its actual (short) height instead of leaving a tall gap.
 */
async function resolvePanelOpenFrame(): Promise<{ width: number; height: number }> {
  const { usePetStore } = await import('@/store/petStore');
  return {
    width: resolvePanelWidth(usePetStore.getState().petPanelWidth),
    height: PET_PANEL_COMPACT_HEIGHT,
  };
}

/**
 * Apply the panel's outer frame (position + size), show it, then re-assert
 * position+size AFTER show. The post-show re-assert is required on macOS:
 * `set_position` / `set_size` on a HIDDEN NSPanel/NSWindow may not take
 * effect reliably (the window manager can defer the frame update until the
 * window is ordered in), and `show()` can reset the frame to the last
 * visible position/size. Calling them again on the now-visible window
 * guarantees the panel lands at the computed spot — same values, so no
 * visible jump. Shared by both open paths so neither can regress on the
 * NSPanel frame-deferral workaround.
 *
 * Frame values carry their units through IPC. macOS shortcut opens use
 * logical points so both reassertions survive a change of display scale.
 */
async function applyPanelFrame(
  position: LogicalPosition | PhysicalPosition,
  size: LogicalSize | PhysicalSize,
): Promise<void> {
  const { invoke } = await import('@tauri-apps/api/core');
  const { emit } = await import('@tauri-apps/api/event');
  await invoke('pet_panel_set_position', { position: new Position(position) });
  await invoke('pet_panel_set_size', { size: new Size(size) });
  await invoke('pet_panel_show');
  await invoke('pet_panel_set_position', { position: new Position(position) });
  await invoke('pet_panel_set_size', { size: new Size(size) });
  // Re-focus as the LAST step of the open gesture. On Windows, opening via
  // a `pet` (focus:false) click leaves Folyn non-foreground, so the
  // `set_focus()` inside `pet_panel_show` can hit Windows' SetForegroundWindow
  // block → panel shows but never gains focus → clicking elsewhere doesn't
  // deactivate it → the unpinned blur auto-hide never fires. Re-issuing
  // focus here (after the visible, user-initiated pet click has satisfied
  // SetForegroundWindow's input-queue recency) gives Windows another chance
  // to promote the panel. Idempotent on macOS / when focus already landed.
  await invoke('pet_panel_set_focus');
  // ponytail: CSS opacity:0 + transition handles the fade-in. The earlier
  // window-level alphaValue mask (NSAnimationContext) crashed with ObjC
  // exceptions ("Rust cannot catch foreign exceptions"). The 忽隐忽现
  // root cause was the racy onFocusChanged → setVisible(false) mid-
  // transition, already fixed by the `pet://panel-fade-out` event listener
  // in PetPanelApp. The transparent window (pet_make_transparent) means
  // CSS opacity:0 shows desktop, not a white flash — silky enough.
  await emit('pet://panel-fade-in');
}

/**
 * If the panel is currently visible, hide it and return `true` (toggle-off).
 * Otherwise return `false` (caller proceeds with open). Shared by both open
 * paths so the toggle-on-second-trigger semantics stay unified.
 */
async function hideIfVisible(): Promise<boolean> {
  const { invoke } = await import('@tauri-apps/api/core');
  const visible = await invoke<boolean>('pet_panel_is_visible');
  if (visible) {
    await invoke('pet_panel_hide');
    return true;
  }
  return false;
}

/**
 * Open the pet-panel quick-action window next to the pet, or hide it if it is
 * already visible (R8 toggle). The panel is an NSPanel at Dock level with
 * `can_join_all_spaces | full_screen_auxiliary`, so it shows over fullscreen
 * apps too — no fullscreen guard needed (the R4 guard that used to abort here
 * was from when the pet/panel could not rise over fullscreen; the NSPanel
 * backend makes it possible, so the guard is removed).
 *
 * Positioning: ALWAYS recompute the panel position from the pet's CURRENT
 * outer position at open time via `computePanelPosition` (the panel's corner
 * attaches to the pet icon's diagonally-opposite corner with `PET_PANEL_GAP`
 * clearance on BOTH axes; the corner is chosen by work-area quadrant so the
 * panel extends into the open quadrant, then shifts inward at screen edges). The
 * saved `petPanelX/Y` is NOT restored — even if the user dragged the panel
 * to a new spot while it was open, the next open snaps back to the
 * pet-relative position. (The panel can still be dragged while open; that
 * drag is just not persisted.) A saved WIDTH is still restored so a
 * user-resized panel keeps its width across opens; the height is always the
 * compact launcher height (`resolvePanelOpenFrame`). All window mutation goes
 * through Rust `invoke` commands so the ACL contract is satisfied (custom
 * commands bypass the ACL; the panel window still has
 * `capabilities/pet-panel.json` for its own `@tauri-apps/api/window` calls
 * — `startDragging`, `outerPosition`).
 */
export async function openOrTogglePetPanel(): Promise<void> {
  try {
    if (await hideIfVisible()) return;

    const { invoke } = await import('@tauri-apps/api/core');
    const probe = await invoke<PetCursorProbeResult>('pet_cursor_probe');
    const rawWorkArea = await invoke<PetWorkAreaResult>('pet_get_work_area');
    const screenSf = rawWorkArea.scale_factor || 1;
    // Native work areas are logical on macOS and physical elsewhere.
    const workArea = isMacPlatform() ? rawWorkArea : {
      ...rawWorkArea,
      x: rawWorkArea.x / screenSf,
      y: rawWorkArea.y / screenSf,
      width: rawWorkArea.width / screenSf,
      height: rawWorkArea.height / screenSf,
    };
    const size = await resolvePanelOpenFrame();

    // Read the current pet size level from petStore so the panel anchor
    // tracks the actual mascot bounds (a large/ small pet shifts where the
    // panel's corner attaches). The pet window's own store instance is kept
    // in sync via the `pet://size-changed` listener in PetApp.
    const { usePetStore } = await import('@/store/petStore');
    const petSize = usePetStore.getState().petSize;

    // ALWAYS recompute the panel position from the pet's current outer
    // position so the panel opens next to the pet (corner-attachment). See
    // `computePanelPosition` for the quadrant + corner math. The computed
    // position is NOT persisted.
    //
    // Unit boundary: `probe.window_x/y` is PHYSICAL px; `computePanelPosition`
    // runs in LOGICAL points. Divide by `screenSf` to get logical, compute,
    // then retain logical units on macOS; other platforms use screen pixels.
    const petPosLogical = { x: probe.window_x / screenSf, y: probe.window_y / screenSf };
    const panelPosLogical = computePanelPosition(petPosLogical, {
      x: workArea.x, y: workArea.y, width: workArea.width, height: workArea.height, scale_factor: screenSf,
    }, size, petSize);
    await applyPanelFrame(
      isMacPlatform()
        ? new LogicalPosition(panelPosLogical)
        : new PhysicalPosition(Math.round(panelPosLogical.x * screenSf), Math.round(panelPosLogical.y * screenSf)),
      isMacPlatform()
        ? new LogicalSize(size)
        : new PhysicalSize(Math.round(size.width * screenSf), Math.round(size.height * screenSf)),
    );
  } catch (err) {
    console.warn('[pet] openOrTogglePetPanel failed:', err);
  }
}

/**
 * Toggle the panel CENTERED on the display the user is looking at (the one
 * under the cursor). Shares sizing, focus and post-show frame reassertion
 * with the mascot-click path.
 *
 * Why centered instead of next-to-the-cursor (the previous behavior): the
 * global shortcut is a keyboard gesture, so there is no meaningful anchor
 * point — the mouse may be parked wherever the user last clicked, on
 * whichever monitor. Centering on the cursor's display means (a) a
 * single-monitor setup gets the predictable "middle of the screen" a
 * Spotlight-style launcher implies, and (b) a multi-monitor setup surfaces
 * the panel on the monitor the user is working on instead of jumping to
 * another display. The cursor's COORDINATES deliberately do not move the
 * panel; only the display it selects does.
 *
 * `getPetCursorContext()` therefore now serves monitor selection only: it
 * resolves the physical→logical cursor conversion needed to ask the platform
 * which monitor that point belongs to, and hands back that monitor's logical
 * work area plus scale factor. The mascot-click path (`openOrTogglePetPanel`)
 * is unchanged — it keeps the pet-corner anchoring.
 */
export async function openPetPanelCentered(): Promise<void> {
  try {
    if (await hideIfVisible()) return;

    // Only the monitor choice comes from the cursor; `cursor` itself is not
    // used for placement.
    const { workArea } = await getPetCursorContext();
    const size = await resolvePanelOpenFrame();
    const position = computeCenteredPanelPosition(workArea, size);
    const sf = workArea.scale_factor;
    await applyPanelFrame(
      isMacPlatform()
        ? new LogicalPosition(position)
        : new PhysicalPosition(Math.round(position.x * sf), Math.round(position.y * sf)),
      isMacPlatform()
        ? new LogicalSize(size)
        : new PhysicalSize(Math.round(size.width * sf), Math.round(size.height * sf)),
    );
    // Summoned via the global shortcut → focus the search box so the user
    // can type immediately (Spotlight/Raycast behavior). Emitted AFTER
    // `applyPanelFrame`'s `pet://panel-fade-in`; by then `pet_panel_show`
    // has run `set_focus()` + `makeFirstResponder(wkwebview)`, so the panel
    // is the key window and the webview is first responder → `.focus()` on
    // the input receives keystrokes. The panel's `pet://panel-fade-in` handler
    // now focuses the input on BOTH open paths (PRD 12-11 R3 — "open = type
    // immediately"); this extra emit is the shortcut's ordered re-focus and is
    // idempotent.
    const { emit } = await import('@tauri-apps/api/event');
    await emit('pet://panel-focus-search');
  } catch (err) {
    console.warn('[pet] openPetPanelCentered failed:', err);
  }
}
