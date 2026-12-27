/* ── Pet mascot sprite ──
 * The default icon is the bundled `pet-icon.html` robot (HTML/CSS animation),
 * rendered through the same sandboxed iframe path as custom HTML icons.
 * Custom icons may be images, HTML/HTM documents, or single-file React
 * components (TSX/JSX).
 *
 * Images render as `<img class="pet-mascot is-img is-<state>">` so the
 * `pet-breathe` keyframes + hover/drag state animations apply unchanged.
 * `object-fit: contain` (set in `pet.css` on `.pet-mascot.is-img`) prevents
 * non-square images from stretching.
 *
 * HTML and React-component icons (including the builtin) render inside a
 * sandboxed iframe (`PetIconDocument` / `BuiltinPetIcon`) at the same mascot
 * box. The iframe is pointer-events:none, so the sprite layer still owns
 * click/drag/hover; the `.pet-mascot` state classes animate the frame exactly
 * like an image.
 *
 * Custom icon: when `petIconSource === 'custom'` and `petIconPath` is set, an
 * image uses `convertFileSrc(petIconPath)` as the `<img>` src and a document /
 * component goes through `PetIconDocument`. The error callbacks clear the flag
 * to `'builtin'` so a missing/corrupt custom file falls back to the bundled
 * HTML robot (PRD fallback requirement).
 */

import { convertFileSrc } from '@tauri-apps/api/core';
import { usePetStore } from '@/store/petStore';
import { isTauri } from '@/utils/platform';
import { mascotSizeForPetSize, type PetSize } from './petPosition';
import { PetIconDocument } from './PetIconDocument';
import { BuiltinPetIcon } from './BuiltinPetIcon';
import { petIconKindForPath } from './petIconKind';
import type { PetIconState } from './petIconProtocol';

export interface PetMascotProps {
  /** Animation state class. The root element receives `is-<state>`. */
  state: PetIconState;
  /** Pet size level — drives the mascot's pixel footprint (see
   *  `mascotSizeForPetSize`). Inline style on the root overrides the
   *  `.pet-mascot { width:72px; height:72px }` CSS rule (which stays as the
   *  medium-default fallback). */
  size?: PetSize;
}

export function PetMascot({ state, size }: PetMascotProps) {
  const petIconSource = usePetStore((s) => s.petIconSource);
  const petIconPath = usePetStore((s) => s.petIconPath);
  // Resolve the mascot pixel size from the level (falls back to the default
  // for unknown values). Inline style on the `<img>` / iframe overrides the
  // `.pet-mascot { width:72px; height:72px }` CSS rule so a small or large
  // mascot renders at the right footprint without needing a per-size CSS rule.
  const mascotPx = mascotSizeForPetSize(size);
  const isCustom = petIconSource === 'custom' && !!petIconPath;
  const kind = isCustom ? petIconKindForPath(petIconPath) : 'image';

  // Missing/corrupt custom icon → clear the flag so the next render uses the
  // bundled HTML robot. Non-fatal; logged for diagnostics.
  const fallbackToBuiltin = () => {
    console.warn('[pet] custom icon load failed, falling back to builtin:', petIconPath);
    usePetStore.getState().setPetIcon('builtin');
  };

  // HTML / React-component custom icon: sandboxed iframe at the mascot box.
  if (isCustom && (kind === 'html' || kind === 'component')) {
    return (
      <PetIconDocument
        path={petIconPath}
        kind={kind}
        className={`pet-mascot is-frame is-${state}`}
        style={{ width: mascotPx, height: mascotPx }}
        title="Folyn pet"
        state={state}
        size={mascotPx}
        onError={fallbackToBuiltin}
      />
    );
  }

  // Custom image: Tauri asset protocol on the user-chosen file. In non-Tauri
  // environments the branch falls through to the builtin icon below.
  if (isCustom && kind === 'image' && isTauri()) {
    return (
      <img
        className={`pet-mascot is-img is-${state}`}
        src={convertFileSrc(petIconPath)}
        alt="Folyn pet"
        style={{ width: mascotPx, height: mascotPx }}
        onError={fallbackToBuiltin}
        draggable={false}
      />
    );
  }

  // Builtin: bundled HTML robot (also the fallback for any missing/unreadable
  // custom icon once the store has been reset to 'builtin').
  return (
    <BuiltinPetIcon
      className={`pet-mascot is-frame is-${state}`}
      style={{ width: mascotPx, height: mascotPx }}
      title="Folyn pet"
      state={state}
      size={mascotPx}
    />
  );
}
