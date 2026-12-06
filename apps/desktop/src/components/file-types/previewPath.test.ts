import { describe, it, expect, beforeEach } from 'vitest';
import { resolvePreviewPath, resolveAssetBase, resolveAssetRef } from './previewPath';
import { homeDir } from '@tauri-apps/api/path';

describe('resolvePreviewPath', () => {
  beforeEach(() => {
    homeDir.mockResolvedValue('/mock/home');
  });

  it('returns an absolute external path unchanged', async () => {
    expect(await resolvePreviewPath('/Users/x/notes/a.md', '~/vault')).toBe(
      '/Users/x/notes/a.md',
    );
  });

  it('expands a ~/ external path against home', async () => {
    expect(await resolvePreviewPath('~/Documents/x.md', '~/vault')).toBe(
      '/mock/home/Documents/x.md',
    );
  });

  it('joins a vault-relative path under the resolved vault root', async () => {
    expect(await resolvePreviewPath('notes/a.md', '~/vault')).toBe(
      '/mock/home/vault/notes/a.md',
    );
  });

  it('joins a vault-relative path under a non-~ vault root', async () => {
    expect(await resolvePreviewPath('a.md', '/srv/vault')).toBe('/srv/vault/a.md');
  });
});

describe('resolveAssetBase', () => {
  beforeEach(() => {
    homeDir.mockResolvedValue('/mock/home');
  });

  it('uses the external file\'s own directory', async () => {
    expect(await resolveAssetBase('/Users/x/docs/a.md', '~/vault')).toBe('/Users/x/docs');
  });

  it('uses the external file\'s own directory for ~ paths', async () => {
    expect(await resolveAssetBase('~/docs/a.md', '~/vault')).toBe('/mock/home/docs');
  });

  it('resolves a vault-relative file\'s directory under the vault root', async () => {
    expect(await resolveAssetBase('sub/a.md', '~/vault')).toBe(
      '/mock/home/vault/sub',
    );
  });

  it('resolves to the vault root when the file has no directory', async () => {
    expect(await resolveAssetBase('a.md', '~/vault')).toBe('/mock/home/vault');
  });
});

describe('resolveAssetRef', () => {
  beforeEach(() => {
    homeDir.mockResolvedValue('/mock/home');
  });

  it('finds assets beside an external Markdown file', async () => {
    expect(await resolveAssetRef('diagram.png', '/Users/x/notes/review.md', '~/vault')).toBe('/Users/x/notes/diagram.png');
  });

  it('finds assets beside a vault-relative Markdown file', async () => {
    expect(await resolveAssetRef('diagram.png', 'notes/review.md', '~/vault')).toBe('/mock/home/vault/notes/diagram.png');
  });

  it('uses an external asset path directly and expands its home directory', async () => {
    expect(await resolveAssetRef('~/pictures/diagram.png', 'notes/review.md', '~/vault')).toBe('/mock/home/pictures/diagram.png');
  });

  it('resolves assets next to a Markdown file at the filesystem root', async () => {
    expect(await resolveAssetRef('diagram.png', '/review.md', '~/vault')).toBe('/diagram.png');
  });
});
