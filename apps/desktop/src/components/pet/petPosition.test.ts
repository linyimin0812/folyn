import { describe, it, expect } from 'vitest';
import {
  computeDefaultPetPosition,
  clampPetPosition,
  computePanelPosition,
  computeCenteredPanelPosition,
  clampPanelPosition,
  resolvePanelSize,
  computeBubblePosition,
  computeCornerToastPosition,
  PET_WINDOW_SIZE,
  PET_MASCOT_SIZE,
  PET_RIGHT_MARGIN,
  PET_BOTTOM_MARGIN,
  PET_MIN_TOP,
  PET_PANEL_WIDTH,
  PET_PANEL_HEIGHT,
  PET_PANEL_MIN_WIDTH,
  PET_PANEL_MIN_HEIGHT,
  PET_PANEL_GAP,
  PET_PANEL_SIZE_VERSION,
  PET_BUBBLE_WIDTH,
  PET_BUBBLE_HEIGHT,
  PET_BUBBLE_GAP,
  type PetWorkArea,
  type Placement,
  type CornerPlacement,
} from './petPosition';

describe('computeDefaultPetPosition', () => {
  // NOTE: the function takes the **work area** size (post-Dock, post-menu-bar),
  // not the full monitor size. The Rust `pet_get_work_area` command returns
  // `NSScreen.visibleFrame` on macOS which already excludes the Dock and menu
  // bar, so the margins here are a small safety inset, not a Dock-clearance
  // buffer. The previous test values assumed full-monitor input and were
  // updated when the work-area rect was introduced.

  it('places the pet at the bottom-right of the work area (physical px)', () => {
    // 2880×1800 work area (retina 1440×900 with auto-hide Dock, full-screen).
    const pos = computeDefaultPetPosition({ width: 2880, height: 1800 });
    const expectedX = 2880 - PET_WINDOW_SIZE - PET_RIGHT_MARGIN;
    const expectedY = 1800 - PET_WINDOW_SIZE - PET_BOTTOM_MARGIN;
    expect(pos.x).toBe(expectedX);
    expect(pos.y).toBe(expectedY);
  });

  it('does NOT divide by scaleFactor (returns physical px, not logical)', () => {
    const a = computeDefaultPetPosition({ width: 2880, height: 1800 });
    const b = computeDefaultPetPosition({ width: 1440, height: 900 });
    expect(a.x).toBe(2880 - PET_WINDOW_SIZE - PET_RIGHT_MARGIN);
    expect(b.x).toBe(1440 - PET_WINDOW_SIZE - PET_RIGHT_MARGIN);
  });

  it('clamps x to >= 0 so a tiny work area cannot push it off-origin', () => {
    const pos = computeDefaultPetPosition({ width: 100, height: 1000 });
    expect(pos.x).toBe(0);
  });

  it('clamps y to >= PET_MIN_TOP so the menu bar never occludes the mascot', () => {
    const pos = computeDefaultPetPosition({ width: 2000, height: 100 });
    expect(pos.y).toBe(PET_MIN_TOP);
  });

  it('clamps a zero-sized work area to {0, PET_MIN_TOP}', () => {
    const pos = computeDefaultPetPosition({ width: 0, height: 0 });
    expect(pos.x).toBe(0);
    expect(pos.y).toBe(PET_MIN_TOP);
  });

  it('keeps the window fully inside the work area for a typical 1440x875 work area', () => {
    const pos = computeDefaultPetPosition({ width: 1440, height: 875 });
    expect(pos.x + PET_WINDOW_SIZE).toBeLessThanOrEqual(1440);
    expect(pos.y + PET_WINDOW_SIZE).toBeLessThanOrEqual(875);
    expect(pos.x).toBeGreaterThan(0);
    expect(pos.y).toBeGreaterThan(0);
  });
});

describe('clampPetPosition', () => {
  const workArea: PetWorkArea = { x: 0, y: 25, width: 1440, height: 875 };

  it('returns the saved position unchanged when it is already on-screen', () => {
    const pos = clampPetPosition({ x: 1300, y: 700 }, workArea);
    expect(pos).toEqual({ x: 1300, y: 700 });
  });

  it('clamps a position that is off the right edge', () => {
    // 2000 is beyond workArea.x + width - PET_WINDOW_SIZE = 1320.
    const pos = clampPetPosition({ x: 2000, y: 700 }, workArea);
    expect(pos.x).toBe(1440 - PET_WINDOW_SIZE);
    expect(pos.y).toBe(700);
  });

  it('clamps a position that is off the bottom edge', () => {
    const pos = clampPetPosition({ x: 1300, y: 99999 }, workArea);
    expect(pos.y).toBe(25 + 875 - PET_WINDOW_SIZE);
    expect(pos.x).toBe(1300);
  });

  it('clamps a position that is off the top edge (negative y)', () => {
    const pos = clampPetPosition({ x: 1300, y: -100 }, workArea);
    expect(pos.y).toBe(25);
    expect(pos.x).toBe(1300);
  });

  it('clamps a position that is off the left edge (negative x)', () => {
    const pos = clampPetPosition({ x: -50, y: 700 }, workArea);
    expect(pos.x).toBe(0);
    expect(pos.y).toBe(700);
  });

  it('handles a work area smaller than the pet window (degenerate)', () => {
    const tiny: PetWorkArea = { x: 0, y: 0, width: 50, height: 50 };
    const pos = clampPetPosition({ x: 1000, y: 1000 }, tiny);
    // The pet is anchored at the work area's top-left; the window overflows
    // but the anchor stays on-screen.
    expect(pos).toEqual({ x: 0, y: 0 });
  });

  it('respects a non-zero work-area origin', () => {
    const shifted: PetWorkArea = { x: 100, y: 100, width: 1000, height: 700 };
    const pos = clampPetPosition({ x: 5000, y: 5000 }, shifted);
    expect(pos.x).toBe(100 + 1000 - PET_WINDOW_SIZE);
    expect(pos.y).toBe(100 + 700 - PET_WINDOW_SIZE);
  });
});

describe('computePanelPosition', () => {
  it.each([
    [{ x: 0, y: 25 }, { x: 0, y: 25, width: 1440, height: 875 }],
    [{ x: 1360, y: 25 }, { x: 0, y: 25, width: 1440, height: 875 }],
    [{ x: 0, y: 820 }, { x: 0, y: 25, width: 1440, height: 875 }],
    [{ x: 1360, y: 820 }, { x: 0, y: 25, width: 1440, height: 875 }],
    [{ x: 700, y: 430 }, { x: 0, y: 25, width: 1440, height: 875 }],
    [{ x: 0, y: 410 }, { x: 0, y: 25, width: 1440, height: 875 }],
    [{ x: -1000, y: -700 }, { x: -1920, y: -1080, width: 1920, height: 1040 }],
  ])('keeps an edge-adaptive panel fully within its work area', (pet, area) => {
    const size = { width: 720, height: 560 };
    const position = computePanelPosition(pet, area, size);
    expect(position.x).toBeGreaterThanOrEqual(area.x);
    expect(position.y).toBeGreaterThanOrEqual(area.y);
    expect(position.x + size.width).toBeLessThanOrEqual(area.x + area.width);
    expect(position.y + size.height).toBeLessThanOrEqual(area.y + area.height);
    expect(size).toEqual({ width: 720, height: 560 });
  });

  // Work area: x=0, y=25, width=1440, height=875. Center = (720, 462.5).
  const workArea: PetWorkArea = { x: 0, y: 25, width: 1440, height: 875 };
  // Default panel size — preserves the pre-existing assertions that were
  // written against the hardcoded PET_PANEL_WIDTH/HEIGHT constants.
  const defaultSize = { width: PET_PANEL_WIDTH, height: PET_PANEL_HEIGHT };
  // The visible mascot icon (88×88) is centered inside the 120×120 pet
  // window — inset = 16px on each side. The panel corner attaches to the
  // ICON's corner, not the window's corner, so the panel visually touches
  // the mascot instead of leaving a 16px+gap gap.
  const inset = (PET_WINDOW_SIZE - PET_MASCOT_SIZE) / 2;
  // Helper: icon bounding box for a pet at petPos.
  const iconBox = (petPos: { x: number; y: number }) => ({
    left: petPos.x + inset,
    right: petPos.x + PET_WINDOW_SIZE - inset,
    top: petPos.y + inset,
    bottom: petPos.y + PET_WINDOW_SIZE - inset,
  });

  it('pet in bottom-right quadrant: panel bottom-right corner at icon top-left corner minus gap', () => {
    // petCenterX = 1300 + 60 = 1360 >= 720 (right half).
    // petCenterY = 700 + 60 = 760 >= 462.5 (bottom half).
    // Panel extends up-left: panel right edge = icon left - gap; panel bottom
    // edge = icon top - gap.
    const petPos = { x: 1300, y: 700 };
    const icon = iconBox(petPos);
    const pos = computePanelPosition(petPos, workArea, defaultSize);
    expect(pos.x).toBe(icon.left - PET_PANEL_GAP - PET_PANEL_WIDTH);
    expect(pos.y).toBe(icon.top - PET_PANEL_GAP - PET_PANEL_HEIGHT);
    // No overlap with icon: panel right <= icon left - gap, panel bottom <=
    // icon top - gap.
    expect(pos.x + PET_PANEL_WIDTH).toBeLessThanOrEqual(icon.left - PET_PANEL_GAP);
    expect(pos.y + PET_PANEL_HEIGHT).toBeLessThanOrEqual(icon.top - PET_PANEL_GAP);
  });

  it('pet in bottom-left quadrant: panel bottom-left corner at icon top-right corner plus gap', () => {
    // petCenterX = 20 + 60 = 80 < 720 (left half).
    // petCenterY = 700 + 60 = 760 >= 462.5 (bottom half).
    // Panel extends up-right: panel left edge = icon right + gap; panel bottom
    // edge = icon top - gap.
    const petPos = { x: 20, y: 700 };
    const icon = iconBox(petPos);
    const pos = computePanelPosition(petPos, workArea, defaultSize);
    expect(pos.x).toBe(icon.right + PET_PANEL_GAP);
    expect(pos.y).toBe(icon.top - PET_PANEL_GAP - PET_PANEL_HEIGHT);
    expect(pos.x).toBeGreaterThanOrEqual(icon.right + PET_PANEL_GAP);
    expect(pos.y + PET_PANEL_HEIGHT).toBeLessThanOrEqual(icon.top - PET_PANEL_GAP);
  });

  it('pet in top-right quadrant: panel top-right corner at icon bottom-left corner minus gap', () => {
    // petCenterX = 1300 + 60 = 1360 >= 720 (right half).
    // petCenterY = 50 + 60 = 110 < 462.5 (top half).
    // Panel extends down-left: panel right edge = icon left - gap; panel top
    // edge = icon bottom + gap.
    const petPos = { x: 1300, y: 50 };
    const icon = iconBox(petPos);
    const pos = computePanelPosition(petPos, workArea, defaultSize);
    expect(pos.x).toBe(icon.left - PET_PANEL_GAP - PET_PANEL_WIDTH);
    expect(pos.y).toBe(icon.bottom + PET_PANEL_GAP);
    expect(pos.x + PET_PANEL_WIDTH).toBeLessThanOrEqual(icon.left - PET_PANEL_GAP);
    expect(pos.y).toBeGreaterThanOrEqual(icon.bottom + PET_PANEL_GAP);
  });

  it('pet in top-left quadrant: panel top-left corner at icon bottom-right corner plus gap', () => {
    // petCenterX = 20 + 60 = 80 < 720 (left half).
    // petCenterY = 50 + 60 = 110 < 462.5 (top half).
    // Panel extends down-right: panel left edge = icon right + gap; panel top
    // edge = icon bottom + gap.
    const petPos = { x: 20, y: 50 };
    const icon = iconBox(petPos);
    const pos = computePanelPosition(petPos, workArea, defaultSize);
    expect(pos.x).toBe(icon.right + PET_PANEL_GAP);
    expect(pos.y).toBe(icon.bottom + PET_PANEL_GAP);
  });

  it('tie-break: pet center exactly at work-area center falls into right/bottom half (extends up-left)', () => {
    // Place pet so its center is exactly at (720, 462.5):
    // petX = 720 - PET_WINDOW_SIZE/2; petY = 462.5 - PET_WINDOW_SIZE/2.
    // `>=` on both axes → right/bottom → panel extends up-left.
    //
    // A panel size that FITS to the left of / above the centered pet is used
    // deliberately: the default 720-wide launcher is wider than the space left
    // of a centered pet on a 1440-wide work area, so the clamp at the work-area
    // origin would mask the quadrant decision this test is about.
    const petPos = { x: 720 - PET_WINDOW_SIZE / 2, y: 462.5 - PET_WINDOW_SIZE / 2 };
    const icon = iconBox(petPos);
    const size = { width: 300, height: 300 };
    const pos = computePanelPosition(petPos, workArea, size);
    expect(pos.x).toBe(icon.left - PET_PANEL_GAP - size.width);
    expect(pos.y).toBe(icon.top - PET_PANEL_GAP - size.height);
  });

  it('respects a non-zero work-area origin for quadrant split', () => {
    // shifted center = (100 + 1000/2, 100 + 700/2) = (600, 450).
    // Pet at (800, 500): petCenter = (860, 560) → right + bottom → up-left.
    const shifted: PetWorkArea = { x: 100, y: 100, width: 1000, height: 700 };
    const petPos = { x: 800, y: 500 };
    const icon = iconBox(petPos);
    // Small enough to stay inside the shifted work area when extending up-left
    // (the 720-wide default would hit its left edge and clamp to `shifted.x`).
    const size = { width: 300, height: 300 };
    const pos = computePanelPosition(petPos, shifted, size);
    expect(pos.x).toBe(icon.left - PET_PANEL_GAP - size.width);
    expect(pos.y).toBe(icon.top - PET_PANEL_GAP - size.height);
  });

  it('prioritizes visible content over avoiding the mascot when room is limited', () => {
    const area = { x: 0, y: 0, width: 800, height: 700 };
    const pos = computePanelPosition({ x: 340, y: 350 }, area, defaultSize);
    expect(pos.y).toBe(0);
    expect(pos.x).toBeGreaterThanOrEqual(0);
    expect(pos.x + PET_PANEL_WIDTH).toBeLessThanOrEqual(area.width);
    expect(pos.y + PET_PANEL_HEIGHT).toBeLessThanOrEqual(area.height);
  });

  it('never overlaps the icon when extending up-left on a normal work area', () => {
    // Regression: when the panel extends up-left, its right edge + gap must
    // be ≤ icon left, and its bottom edge + gap must be ≤ icon top.
    const petPos = { x: 1300, y: 700 };
    const icon = iconBox(petPos);
    const pos = computePanelPosition(petPos, workArea, defaultSize);
    expect(pos.x + PET_PANEL_WIDTH).toBeLessThanOrEqual(icon.left - PET_PANEL_GAP);
    expect(pos.y + PET_PANEL_HEIGHT).toBeLessThanOrEqual(icon.top - PET_PANEL_GAP);
  });

  it('clamps by the ACTUAL panel size when resized larger (regression)', () => {
    // Regression: user resized the panel to 600×700 (logical) and saved the
    // size. The panel's corner must still attach to the icon's opposite corner
    // minus gap, computed against 600×700 — NOT against the default 600×840
    // (which would leave the corner drifting off the icon). Pet at
    // (1300, 700) in the bottom-right quadrant → panel extends up-left:
    // panel right edge = icon left - gap; panel bottom edge = icon top - gap.
    const petPos = { x: 1300, y: 700 };
    const icon = iconBox(petPos);
    const pos = computePanelPosition(
      petPos,
      workArea,
      { width: 600, height: 700 },
    );
    expect(pos.x).toBe(icon.left - PET_PANEL_GAP - 600);
    expect(pos.y).toBe(workArea.y);
    // Keep the gap horizontally; vertically prioritize the screen boundary.
    expect(pos.x + 600).toBeLessThanOrEqual(icon.left - PET_PANEL_GAP);
    expect(pos.y + 700).toBeLessThanOrEqual(workArea.y + workArea.height);
  });
});

describe('clampPanelPosition', () => {
  const workArea: PetWorkArea = { x: 0, y: 25, width: 1440, height: 875 };
  // Default panel size — preserves the pre-existing assertions that were
  // written against the hardcoded PET_PANEL_WIDTH/HEIGHT constants.
  const defaultSize = { width: PET_PANEL_WIDTH, height: PET_PANEL_HEIGHT };

  it('returns the saved position unchanged when already on-screen', () => {
    const pos = clampPanelPosition({ x: 100, y: 30 }, workArea, defaultSize);
    expect(pos).toEqual({ x: 100, y: 30 });
  });

  it('clamps a position off the right edge', () => {
    const pos = clampPanelPosition({ x: 99999, y: 100 }, workArea, defaultSize);
    expect(pos.x).toBe(workArea.x + workArea.width - PET_PANEL_WIDTH);
  });

  it('clamps a position off the bottom edge', () => {
    const pos = clampPanelPosition({ x: 100, y: 99999 }, workArea, defaultSize);
    expect(pos.y).toBe(workArea.y + workArea.height - PET_PANEL_HEIGHT);
  });

  it('clamps a position off the top/left edges', () => {
    const pos = clampPanelPosition({ x: -50, y: -50 }, workArea, defaultSize);
    expect(pos.x).toBe(workArea.x);
    expect(pos.y).toBe(workArea.y);
  });

  it('handles a work area smaller than the panel (degenerate)', () => {
    const tiny: PetWorkArea = { x: 0, y: 0, width: 100, height: 100 };
    const pos = clampPanelPosition({ x: 5000, y: 5000 }, tiny, defaultSize);
    expect(pos).toEqual({ x: 0, y: 0 });
  });

  it('clamps by the ACTUAL panel size when resized larger (regression)', () => {
    // Regression: user resized the panel to 600×700 (logical) and saved a
    // position near the bottom-right of a 1440×900 work area. The old
    // implementation hardcoded 380×520 → maxX=1060, maxY=380 → position
    // stayed at (1000, 300) and the 600×700 panel overflowed by 160px on
    // X and 100px on Y. With the actual size, maxX=840 and maxY=200 so the
    // whole panel fits.
    const retina: PetWorkArea = {
      x: 0,
      y: 0,
      width: 1440,
      height: 900,
      scale_factor: 1,
    };
    const pos = clampPanelPosition(
      { x: 1000, y: 300 },
      retina,
      { width: 600, height: 700 },
    );
    expect(pos).toEqual({ x: 840, y: 200 });
  });

  it('leaves the position unchanged when the panel is smaller than default', () => {
    // A panel shrunk to 300×400 at (100, 100) is well inside the work area —
    // clamp should be a no-op.
    const pos = clampPanelPosition(
      { x: 100, y: 100 },
      workArea,
      { width: 300, height: 400 },
    );
    expect(pos).toEqual({ x: 100, y: 100 });
  });
});

describe('resolvePanelSize', () => {

  it('returns the user-selected size when the version matches', () => {
    // User dimensions stay in logical points regardless of monitor scale.
    // The width must stay above PET_PANEL_MIN_WIDTH (520 — the 7-column grid's
    // readability floor) or the minimum branch below would floor it.
    const size = resolvePanelSize(
      { width: 600, height: 520 },
      PET_PANEL_SIZE_VERSION,
    );
    expect(size).toEqual({ width: 600, height: 520 });
  });

  it('returns the default when the saved version mismatches (e.g. default-size bump)', () => {
    // Simulates an existing user whose persisted size is the OLD default
    // (380×520) saved with version 0 — the default has since bumped to
    // 440×620 (version 1). The saved size must be IGNORED so the new
    // default applies on next open instead of being shadowed.
    const size = resolvePanelSize(
      { width: 380, height: 520 },
      0, // pre-versioning / mismatched
    );
    expect(size).toEqual({ width: PET_PANEL_WIDTH, height: PET_PANEL_HEIGHT });
  });

  it('returns the default on first-ever open (saved.width <= 0)', () => {
    // `petPanelWidth/Height` default to -1 (unset). Even with a matching
    // version (an impossible state in practice — version is 0 on first
    // open — but the helper guards defensively), a non-positive saved
    // dimension falls through to the default branch.
    const size = resolvePanelSize(
      { width: -1, height: -1 },
      PET_PANEL_SIZE_VERSION,
    );
    expect(size).toEqual({ width: PET_PANEL_WIDTH, height: PET_PANEL_HEIGHT });
  });

  it('preserves the user size even when it exceeds the current screen', () => {
    // No monitor-dependent maximum: screen bounds only affect position.
    const size = resolvePanelSize(
      { width: 2000, height: 1500 },
      PET_PANEL_SIZE_VERSION,
    );
    expect(size).toEqual({ width: 2000, height: 1500 });
  });

  it('ignores the saved size even if it fits the work area when the version mismatches', () => {
    // Regression guard: a saved size that happens to fit the work area must
    // STILL be ignored when the version mismatches — the version-gate is
    // authoritative, not the size's validity. Otherwise a default-bump
    // would silently no-op for users whose saved size happened to fit.
    const size = resolvePanelSize(
      { width: 500, height: 700 }, // fits 1440×875
      0, // mismatched version
    );
    expect(size).toEqual({ width: PET_PANEL_WIDTH, height: PET_PANEL_HEIGHT });
  });

  it('enforces minimums on a saved size that drops below PET_PANEL_MIN_*', () => {
    // Match the native window's minimum resize dimensions.
    const size = resolvePanelSize(
      { width: 100, height: 100 },
      PET_PANEL_SIZE_VERSION,
    );
    expect(size.width).toBe(PET_PANEL_MIN_WIDTH);
    expect(size.height).toBe(PET_PANEL_MIN_HEIGHT);
  });
});

describe('computeCenteredPanelPosition', () => {
  // Work area mirrors a 1440×900 screen minus the 25pt menu bar; the panel
  // opens compact (saved width × PET_PANEL_COMPACT_HEIGHT).
  const workArea: PetWorkArea = { x: 0, y: 25, width: 1440, height: 875, scale_factor: 2 };
  const size = { width: 440, height: 170 };

  it('centers the panel in the work area (the cursor no longer takes part)', () => {
    // x = 0 + (1440 - 440) / 2 = 500.
    // y = 25 + (875 - 170) / 2 = 25 + 352.5 = 377.5 → 378.
    expect(computeCenteredPanelPosition(workArea, size)).toEqual({ x: 500, y: 378 });
  });

  it('rounds a half-point center instead of truncating it', () => {
    // (1440 - 439) / 2 = 500.5 → 501; (875 - 170) / 2 = 352.5 → 353.
    const pos = computeCenteredPanelPosition(workArea, { width: 439, height: 170 });
    expect(pos).toEqual({ x: 501, y: 378 });
  });

  it('does not move with the cursor — the same work area always yields the same position', () => {
    // The signature has no cursor parameter at all; this pins that the result
    // is a pure function of the display rect + panel size (an accidental
    // reintroduction of an offset would break the equalities below).
    const first = computeCenteredPanelPosition(workArea, size);
    const second = computeCenteredPanelPosition({ ...workArea }, size);
    expect(second).toEqual(first);
    // Panel is (up to half a point of rounding) as far from the left edge as
    // from the right edge, and likewise top/bottom.
    const leftGap = first.x - workArea.x;
    const topGap = first.y - workArea.y;
    expect(Math.abs(leftGap - (workArea.width - (leftGap + size.width)))).toBeLessThanOrEqual(1);
    expect(Math.abs(topGap - (workArea.height - (topGap + size.height)))).toBeLessThanOrEqual(1);
  });

  it('handles a secondary display with a negative origin (left of the primary)', () => {
    // Display sits at x=-1920, y=-1080 with a 1040pt-tall work area.
    const area: PetWorkArea = { x: -1920, y: -1080, width: 1920, height: 1040 };
    // x = -1920 + (1920 - 440) / 2 = -1920 + 740 = -1180.
    // y = -1080 + (1040 - 170) / 2 = -1080 + 435 = -645.
    expect(computeCenteredPanelPosition(area, size)).toEqual({ x: -1180, y: -645 });
  });

  it('handles a secondary display placed above the primary (negative y only)', () => {
    const area: PetWorkArea = { x: 0, y: -900, width: 1280, height: 900 };
    // x = (1280 - 440) / 2 = 420; y = -900 + (900 - 170) / 2 = -900 + 365 = -535.
    expect(computeCenteredPanelPosition(area, size)).toEqual({ x: 420, y: -535 });
  });

  it('centers on a mixed-DPI non-primary display using its own work area', () => {
    // A 1x secondary display to the right of a Retina primary: the caller has
    // already divided the raw work area by that display's scale factor, so the
    // math here is scale-agnostic — verify it only needs the rect.
    const area: PetWorkArea = { x: 1440, y: 0, width: 1920, height: 1080, scale_factor: 1 };
    // x = 1440 + (1920 - 440) / 2 = 1440 + 740 = 2180.
    // y = 0 + (1080 - 170) / 2 = 455.
    expect(computeCenteredPanelPosition(area, size)).toEqual({ x: 2180, y: 455 });
  });

  it('keeps a panel that exactly fills one axis at the work-area origin on that axis', () => {
    const area: PetWorkArea = { x: 100, y: 50, width: 440, height: 875 };
    // Width equals the work area → inset 0 → x = workArea.x.
    expect(computeCenteredPanelPosition(area, size).x).toBe(100);
  });

  it('pins oversized panels to the work-area origin instead of a negative offset', () => {
    // Degenerate: the panel is larger than the display on both axes. It must
    // overflow the FAR edge, never start left/above the work area.
    const area: PetWorkArea = { x: 100, y: 50, width: 100, height: 100 };
    expect(computeCenteredPanelPosition(area, size)).toEqual({ x: 100, y: 50 });
  });

  it('clamps only the oversized axis in a mixed degenerate case', () => {
    // Tall enough but too narrow: Y centers normally, X pins to the origin.
    const area: PetWorkArea = { x: -50, y: 0, width: 300, height: 900 };
    // x → -50 (panel wider than 300); y = 0 + (900 - 170) / 2 = 365.
    expect(computeCenteredPanelPosition(area, size)).toEqual({ x: -50, y: 365 });
  });
});

describe('computeBubblePosition', () => {
  // Medium pet (96×96). Work area mirrors a 1440×875 desktop minus menu bar.
  const workArea: PetWorkArea = { x: 0, y: 25, width: 1440, height: 875, scale_factor: 2 };

  it('places the bubble above the pet, centered on the pet (bottom-right pet)', () => {
    const petPos = { x: 1344, y: 731 }; // petCenterX = 1392
    const pos = computeBubblePosition(petPos, workArea);
    // X centered on pet then clamped into work area (maxX = 1440-320 = 1120).
    expect(pos.x).toBe(1120);
    // Y = petTop - gap - bubbleHeight = 731 - 6 - 120 = 605 (>= 25, so above).
    expect(pos.y).toBe(605);
  });

  it('flips below the pet when there is no room above (menu bar)', () => {
    const petPos = { x: 600, y: 30 }; // aboveY = -96 < 25 → flip
    const pos = computeBubblePosition(petPos, workArea);
    // X centered: 648 - 160 = 488, within [0, 1120].
    expect(pos.x).toBe(488);
    // Y = petTop + petSize + gap = 30 + 96 + 6 = 132.
    expect(pos.y).toBe(132);
  });

  it('clamps X to the work-area right edge when the pet is near the right edge', () => {
    const petPos = { x: 1500, y: 731 }; // petCenterX = 1548 → raw x = 1388
    const pos = computeBubblePosition(petPos, workArea);
    expect(pos.x).toBe(1120); // clamped to maxX
    expect(pos.y).toBe(605);
  });

  it('respects a nonzero work-area origin', () => {
    const wa: PetWorkArea = { x: 100, y: 50, width: 1000, height: 600, scale_factor: 2 };
    const petPos = { x: 1056, y: 554 }; // petCenterX = 1104 → raw x = 944
    const pos = computeBubblePosition(petPos, wa);
    // maxX = 100 + 1000 - 320 = 780 → 944 clamps down to 780.
    expect(pos.x).toBe(780);
    // aboveY = 554 - 6 - 120 = 428 (>= 50, so above).
    expect(pos.y).toBe(428);
  });

  it('keeps the bubble inside the work area when the pet is small', () => {
    const petPos = { x: 20, y: 40 };
    const pos = computeBubblePosition(petPos, workArea, '50');
    // 50% pet = 48px; petCenterX = 20+24 = 44 → raw x = 44-160 = -116 → clamped to 0.
    expect(pos.x).toBe(0);
    // aboveY = 40 - 6 - 120 = -86 < 25 → below = 40 + 48 + 6 = 94.
    expect(pos.y).toBe(94);
  });

  it('honors a custom bubbleSize (e.g. 540×280 Cloudia card) for clamp + flip', () => {
    // Pet at bottom-right; the 540×280 card centers on the pet and clamps to
    // the right edge of the work area.
    const petPos = { x: 1344, y: 731 }; // petCenterX = 1392
    const pos = computeBubblePosition(petPos, workArea, '100', {
      width: 540,
      height: 280,
    });
    // maxX = 1440 - 540 = 900 → raw x = 1392 - 270 = 1122 → clamped to 900.
    expect(pos.x).toBe(900);
    // aboveY = 731 - 6 - 280 = 445 (>= 25, so above).
    expect(pos.y).toBe(445);
  });

  it('flips below for a tall custom bubble when above has no room', () => {
    // Pet near the menu bar; a 280-tall card cannot fit above.
    const petPos = { x: 600, y: 30 };
    const pos = computeBubblePosition(petPos, workArea, '100', {
      width: 540,
      height: 280,
    });
    // X centered: 648 - 270 = 378, within [0, 900].
    expect(pos.x).toBe(378);
    // aboveY = 30 - 6 - 280 = -256 < 25 → below = 30 + 96 + 6 = 132.
    expect(pos.y).toBe(132);
  });

  // ── Placement-aware behavior (PRD: pet-popover-corner) ───────────────────
  // 12 antd-style placements. Default 'top' preserves the legacy behavior
  // proven by the tests above; the cases below cover the other 11 placements
  // + flip + auto-shift rules.

  describe('placement: bottom', () => {
    it('places the bubble below the pet, centered (default pet size)', () => {
      const petPos = { x: 600, y: 400 };
      const pos = computeBubblePosition(petPos, workArea, '100', undefined, 'bottom');
      // X centered: 648 - 160 = 488.
      expect(pos.x).toBe(488);
      // Y = petTop + petSize + gap = 400 + 96 + 6 = 502.
      expect(pos.y).toBe(502);
    });

    it('flips above when there is no room below (pet at screen bottom)', () => {
      const petPos = { x: 600, y: 850 }; // belowY = 850 + 96 + 6 = 952 > 25+875 = 900
      const pos = computeBubblePosition(petPos, workArea, '100', undefined, 'bottom');
      // Y above = 850 - 6 - 120 = 724 (>= 25, fits).
      expect(pos.y).toBe(724);
    });

    it('clamps X to the work-area left edge when pet near left edge', () => {
      const petPos = { x: 0, y: 400 }; // petCenterX = 48 → raw x = -112
      const pos = computeBubblePosition(petPos, workArea, '100', undefined, 'bottom');
      expect(pos.x).toBe(0);
    });
  });

  describe('placement: topLeft / topRight / bottomLeft / bottomRight', () => {
    it('topLeft: bubble left edge aligns to pet left, bubble above pet', () => {
      const petPos = { x: 600, y: 400 };
      const pos = computeBubblePosition(petPos, workArea, '100', undefined, 'topLeft');
      // X: bubble left = pet left = 600.
      expect(pos.x).toBe(600);
      // Y = petTop - gap - bubbleH = 400 - 6 - 120 = 274.
      expect(pos.y).toBe(274);
    });

    it('topLeft flips vertically to bottomLeft when above has no room', () => {
      const petPos = { x: 600, y: 30 }; // aboveY = 30 - 6 - 120 = -96 < 25
      const pos = computeBubblePosition(petPos, workArea, '100', undefined, 'topLeft');
      // X preserved: 600.
      expect(pos.x).toBe(600);
      // Y = 30 + 96 + 6 = 132.
      expect(pos.y).toBe(132);
    });

    it('topRight: bubble right edge aligns to pet right, bubble above pet', () => {
      const petPos = { x: 600, y: 400 };
      const pos = computeBubblePosition(petPos, workArea, '100', undefined, 'topRight');
      // X: bubble right = pet right = 600 + 96 = 696 → bubble left = 696 - 320 = 376.
      expect(pos.x).toBe(376);
      // Y = 274 (same as topLeft).
      expect(pos.y).toBe(274);
    });

    it('topRight flips vertically to bottomRight when above has no room', () => {
      const petPos = { x: 600, y: 30 };
      const pos = computeBubblePosition(petPos, workArea, '100', undefined, 'topRight');
      expect(pos.x).toBe(376);
      expect(pos.y).toBe(132);
    });

    it('bottomLeft: bubble left edge aligns to pet left, bubble below pet', () => {
      const petPos = { x: 600, y: 400 };
      const pos = computeBubblePosition(petPos, workArea, '100', undefined, 'bottomLeft');
      expect(pos.x).toBe(600);
      expect(pos.y).toBe(502);
    });

    it('bottomLeft flips vertically to topLeft when below has no room', () => {
      const petPos = { x: 600, y: 850 };
      const pos = computeBubblePosition(petPos, workArea, '100', undefined, 'bottomLeft');
      expect(pos.x).toBe(600);
      expect(pos.y).toBe(724);
    });

    it('bottomRight: bubble right edge aligns to pet right, bubble below pet', () => {
      const petPos = { x: 600, y: 400 };
      const pos = computeBubblePosition(petPos, workArea, '100', undefined, 'bottomRight');
      expect(pos.x).toBe(376);
      expect(pos.y).toBe(502);
    });
  });

  describe('placement: left / right (single direction, Y auto-shift)', () => {
    it('left: bubble to the left of pet, vertically centered on pet', () => {
      const petPos = { x: 600, y: 400 };
      const pos = computeBubblePosition(petPos, workArea, '100', undefined, 'left');
      // X = petLeft - gap - bubbleW = 600 - 6 - 320 = 274.
      expect(pos.x).toBe(274);
      // Y centered: petCenterY - bubbleH/2 = 448 - 60 = 388.
      expect(pos.y).toBe(388);
    });

    it('left flips to right when there is no room on the left (pet at left edge)', () => {
      const petPos = { x: 100, y: 400 }; // leftX = 100 - 6 - 320 = -226 < 0
      const pos = computeBubblePosition(petPos, workArea, '100', undefined, 'left');
      // X = petRight + gap = 100 + 96 + 6 = 202.
      expect(pos.x).toBe(202);
      expect(pos.y).toBe(388);
    });

    it('left clamps Y to work-area top when pet near top', () => {
      const petPos = { x: 600, y: 25 }; // petCenterY = 73 → raw y = 13 < 25
      const pos = computeBubblePosition(petPos, workArea, '100', undefined, 'left');
      expect(pos.x).toBe(274);
      expect(pos.y).toBe(25); // clamped to workArea.y
    });

    it('left clamps Y to work-area bottom when pet near bottom', () => {
      const petPos = { x: 600, y: 850 }; // petCenterY = 898 → raw y = 838 → 838+120=958 > 900 → clamp
      const pos = computeBubblePosition(petPos, workArea, '100', undefined, 'left');
      expect(pos.x).toBe(274);
      // maxY = 25 + 875 - 120 = 780.
      expect(pos.y).toBe(780);
    });

    it('right: bubble to the right of pet, vertically centered on pet', () => {
      const petPos = { x: 600, y: 400 };
      const pos = computeBubblePosition(petPos, workArea, '100', undefined, 'right');
      // X = petRight + gap = 696 + 6 = 702.
      expect(pos.x).toBe(702);
      expect(pos.y).toBe(388);
    });

    it('right flips to left when there is no room on the right (pet at right edge)', () => {
      const petPos = { x: 1300, y: 400 }; // rightX = 1300 + 96 + 6 = 1402 → 1402+320=1722 > 1440
      const pos = computeBubblePosition(petPos, workArea, '100', undefined, 'right');
      // X = petLeft - gap - bubbleW = 1300 - 6 - 320 = 974.
      expect(pos.x).toBe(974);
      expect(pos.y).toBe(388);
    });
  });

  describe('placement: leftTop / leftBottom / rightTop / rightBottom', () => {
    it('leftTop: bubble top edge aligns to pet top, bubble left of pet', () => {
      const petPos = { x: 600, y: 400 };
      const pos = computeBubblePosition(petPos, workArea, '100', undefined, 'leftTop');
      // X = petLeft - gap - bubbleW = 274.
      expect(pos.x).toBe(274);
      // Y = petTop = 400.
      expect(pos.y).toBe(400);
    });

    it('leftTop flips horizontally to rightTop when left has no room', () => {
      const petPos = { x: 100, y: 400 };
      const pos = computeBubblePosition(petPos, workArea, '100', undefined, 'leftTop');
      // X = petRight + gap = 100 + 96 + 6 = 202.
      expect(pos.x).toBe(202);
      // Y preserved: 400.
      expect(pos.y).toBe(400);
    });

    it('leftBottom: bubble bottom edge aligns to pet bottom, bubble left of pet', () => {
      const petPos = { x: 600, y: 400 };
      const pos = computeBubblePosition(petPos, workArea, '100', undefined, 'leftBottom');
      expect(pos.x).toBe(274);
      // Y = petBottom - bubbleH = 400 + 96 - 120 = 376.
      expect(pos.y).toBe(376);
    });

    it('rightTop: bubble top edge aligns to pet top, bubble right of pet', () => {
      const petPos = { x: 600, y: 400 };
      const pos = computeBubblePosition(petPos, workArea, '100', undefined, 'rightTop');
      // X = petRight + gap = 702.
      expect(pos.x).toBe(702);
      expect(pos.y).toBe(400);
    });

    it('rightBottom: bubble bottom edge aligns to pet bottom, bubble right of pet', () => {
      const petPos = { x: 600, y: 400 };
      const pos = computeBubblePosition(petPos, workArea, '100', undefined, 'rightBottom');
      expect(pos.x).toBe(702);
      expect(pos.y).toBe(376);
    });
  });
});

describe('computeCornerToastPosition', () => {
  // Work area mirrors a 1440×875 desktop minus menu bar.
  const workArea: PetWorkArea = { x: 0, y: 25, width: 1440, height: 875, scale_factor: 2 };

  it('places the bottom-right corner: x = right − width − margin, y = bottom − stack − margin', () => {
    // stackHeight = 80 (single card).
    const pos = computeCornerToastPosition('bottomRight', workArea, 80);
    // x = 0 + 1440 - 320 - 16 = 1104.
    expect(pos.x).toBe(1104);
    // y = 25 + 875 - 80 - 16 = 804.
    expect(pos.y).toBe(804);
  });

  it('places the top-left corner: x = left + margin, y = top + margin', () => {
    const pos = computeCornerToastPosition('topLeft', workArea, 80);
    expect(pos.x).toBe(16);
    expect(pos.y).toBe(25 + 16); // 41
  });

  it('places the top-right corner: right-side x, top-side y', () => {
    // stackHeight = 168 (2 cards: 2*80 + 1*8).
    const pos = computeCornerToastPosition('topRight', workArea, 168);
    // x = 1440 - 320 - 16 = 1104; y = 25 + 16 = 41.
    expect(pos.x).toBe(1104);
    expect(pos.y).toBe(41);
  });

  it('places the bottom-left corner: left-side x, bottom-side y', () => {
    const pos = computeCornerToastPosition('bottomLeft', workArea, 168);
    // x = 0 + 16 = 16.
    // y = 25 + 875 - 168 - 16 = 716.
    expect(pos.x).toBe(16);
    expect(pos.y).toBe(716);
  });

  it('y drops as stackHeight grows: 3 cards at bottomRight', () => {
    // stackHeight = 256 (3 cards: 3*80 + 2*8).
    const pos = computeCornerToastPosition('bottomRight', workArea, 256);
    // y = 25 + 875 - 256 - 16 = 628.
    expect(pos.y).toBe(628);
    // x unchanged.
    expect(pos.x).toBe(1104);
  });

  it('returns the work-area origin for stackHeight = 0 (caller hides the window)', () => {
    const pos = computeCornerToastPosition('bottomRight', workArea, 0);
    expect(pos).toEqual({ x: 0, y: 25 });
  });

  it('respects a nonzero work-area origin', () => {
    const wa: PetWorkArea = { x: 100, y: 50, width: 1000, height: 600 };
    const pos = computeCornerToastPosition('bottomRight', wa, 80);
    // x = 100 + 1000 - 320 - 16 = 764; y = 50 + 600 - 80 - 16 = 554.
    expect(pos.x).toBe(764);
    expect(pos.y).toBe(554);
  });
});
