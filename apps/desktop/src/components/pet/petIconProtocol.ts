/**
 * Host ↔ pet-icon runtime protocol (Pet Icon Standard v1).
 *
 * The host owns hover/drag/click state. Icon documents (HTML and React
 * components) receive it through a postMessage channel and the runtime
 * reflects it onto the document:
 *   - `document.documentElement.dataset.petState` (data-pet-state="idle|hover|drag|click")
 *   - `--pet-size` CSS custom property (the square icon box, in CSS px)
 * React components additionally receive `{ state, size }` as props.
 *
 * See `.trellis/spec/desktop/frontend/pet-icon-format.md` for the full standard.
 */

export type PetIconState = 'idle' | 'hover' | 'drag' | 'click';

export const PET_ICON_STATES: readonly PetIconState[] = ['idle', 'hover', 'drag', 'click'];

/** postMessage `type` used for host → icon state updates. */
export const PET_ICON_STATE_MESSAGE = 'folyn-pet-icon:state';

/** postMessage `source` used for icon → host error reports. */
export const PET_ICON_ERROR_SOURCE = 'folyn-pet-icon';

/** Attribute set on the icon document's `<html>`. */
export const PET_ICON_STATE_ATTRIBUTE = 'data-pet-state';

/** CSS custom property set on the icon document's `<html>`. */
export const PET_ICON_SIZE_VARIABLE = '--pet-size';

export interface PetIconStateMessage {
  type: typeof PET_ICON_STATE_MESSAGE;
  state: PetIconState;
  /** Rendered box width in CSS px. Omitted when the box cannot be measured. */
  size?: number;
}

export function createPetIconStateMessage(
  state: PetIconState,
  size?: number,
): PetIconStateMessage {
  return size !== undefined
    ? { type: PET_ICON_STATE_MESSAGE, state, size }
    : { type: PET_ICON_STATE_MESSAGE, state };
}
