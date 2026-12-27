import { describe, it, expect } from 'vitest';
import {
  PET_ICON_EXTENSIONS,
  isSupportedPetIconPath,
  petIconExtension,
  petIconKindForPath,
} from './petIconKind';

describe('petIconKindForPath', () => {
  it.each(['png', 'jpg', 'jpeg', 'webp', 'svg', 'gif'])('treats .%s as an image', (ext) => {
    expect(petIconKindForPath(`/Users/me/.folyn/pet-icon/pet-icon-1.${ext}`)).toBe('image');
  });

  it.each(['html', 'htm'])('treats .%s as an HTML document', (ext) => {
    expect(petIconKindForPath(`/Users/me/pet.${ext}`)).toBe('html');
  });

  it.each(['tsx', 'jsx'])('treats .%s as a React component', (ext) => {
    expect(petIconKindForPath(`/Users/me/pet.${ext}`)).toBe('component');
  });

  it('is case-insensitive and only reads the final extension', () => {
    expect(petIconKindForPath('/tmp/PET.HTML')).toBe('html');
    expect(petIconKindForPath('/tmp/pet.v2.TSX')).toBe('component');
    expect(petIconExtension('/tmp.folder/pet.gif')).toBe('gif');
  });

  it('handles Windows paths and dotfiles', () => {
    expect(petIconKindForPath('C:\\Users\\me\\pet.html')).toBe('html');
    expect(petIconExtension('/tmp/.pet')).toBe('');
    expect(petIconKindForPath('/tmp/no-extension')).toBe('image');
  });
});

describe('PET_ICON_EXTENSIONS', () => {
  it('contains every supported format', () => {
    expect(PET_ICON_EXTENSIONS).toEqual(
      expect.arrayContaining(['png', 'jpg', 'jpeg', 'webp', 'svg', 'gif', 'html', 'htm', 'tsx', 'jsx']),
    );
  });

  it('matches isSupportedPetIconPath', () => {
    for (const ext of PET_ICON_EXTENSIONS) {
      expect(isSupportedPetIconPath(`/tmp/pet.${ext}`)).toBe(true);
    }
    expect(isSupportedPetIconPath('/tmp/pet.exe')).toBe(false);
  });
});
