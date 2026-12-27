import builtinPetIconHtml from '@/assets/pet-icon.html?raw';
import { buildPetHtmlDocument } from './petIconDocumentBuilder';
import { PetIconFrame, type PetIconFrameProps } from './PetIconDocument';

/**
 * The default Folyn pet is the 15:8 robot from the original `pet.html`,
 * bundled as `assets/pet-icon.html` and rendered through the same sandboxed
 * iframe + state protocol as custom HTML icons.
 *
 * The `transform: scale(...)` in that file is applied by a tiny inline
 * ResizeObserver script rather than CSS `tan(atan2(...))` — WebKit computes
 * the latter incorrectly inside small iframes (turning the robot invisible
 * or oversized at some sizes).
 */
const BUILTIN_PET_ICON_DOC = buildPetHtmlDocument(builtinPetIconHtml);

export type BuiltinPetIconProps = Omit<PetIconFrameProps, 'doc'>;

export function BuiltinPetIcon(props: BuiltinPetIconProps) {
  return <PetIconFrame doc={BUILTIN_PET_ICON_DOC} {...props} />;
}
