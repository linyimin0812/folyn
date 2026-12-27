/** Desktop pet icon formats derived from the icon file's extension. */

export const PET_ICON_IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'svg', 'gif'] as const;
export const PET_ICON_HTML_EXTENSIONS = ['html', 'htm'] as const;
export const PET_ICON_COMPONENT_EXTENSIONS = ['tsx', 'jsx'] as const;

export type PetIconKind = 'image' | 'html' | 'component';

/** Every extension the custom-icon picker accepts. Keep in sync with the
 *  upload gate in `PetSettings.tsx` (it reads this list directly). */
export const PET_ICON_EXTENSIONS: string[] = [
  ...PET_ICON_IMAGE_EXTENSIONS,
  ...PET_ICON_HTML_EXTENSIONS,
  ...PET_ICON_COMPONENT_EXTENSIONS,
];

export function petIconExtension(path: string): string {
  const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export function petIconKindForPath(path: string): PetIconKind {
  const ext = petIconExtension(path);
  if ((PET_ICON_HTML_EXTENSIONS as readonly string[]).includes(ext)) return 'html';
  if ((PET_ICON_COMPONENT_EXTENSIONS as readonly string[]).includes(ext)) return 'component';
  return 'image';
}

export function isSupportedPetIconPath(path: string): boolean {
  return PET_ICON_EXTENSIONS.includes(petIconExtension(path));
}
