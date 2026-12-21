import { invoke } from '@tauri-apps/api/core';
import { describe, it, expect, vi } from 'vitest';
import { resolveManifestIcon, pickCatalogText, useExtensionStore } from './extensionStore';

describe('resolveManifestIcon', () => {
  it('prefers the top-level manifest icon', () => {
    expect(
      resolveManifestIcon({
        icon: '🚀',
        contributes: { features: [{ icon: '<svg></svg>' }] },
      }),
    ).toBe('🚀');
  });

  it('falls back to the first contribution icon (features first)', () => {
    expect(
      resolveManifestIcon({
        contributes: {
          commands: [{ icon: '📝' }],
          features: [{ icon: '<svg width="16" height="16"></svg>' }],
        },
      }),
    ).toBe('<svg width="16" height="16"></svg>');
  });

  it('walks the priority order features → tools → containers → commands → fileTemplates', () => {
    expect(
      resolveManifestIcon({
        contributes: { tools: [{ icon: '🛠' }], commands: [{ icon: '📝' }] },
      }),
    ).toBe('🛠');
    expect(
      resolveManifestIcon({
        contributes: { containers: [{ icon: '✅' }], commands: [{ icon: '📝' }] },
      }),
    ).toBe('✅');
    expect(
      resolveManifestIcon({
        contributes: { fileTemplates: [{ icon: '🗂' }], commands: [{ icon: '📝' }] },
      }),
    ).toBe('📝');
  });

  it('skips empty icons and keeps scanning', () => {
    expect(
      resolveManifestIcon({
        contributes: {
          features: [{ icon: '   ' }, { icon: '' }],
          containers: [{ icon: '💡' }],
        },
      }),
    ).toBe('💡');
  });

  it('returns undefined when no icon is declared anywhere', () => {
    expect(resolveManifestIcon({})).toBeUndefined();
    expect(resolveManifestIcon({ contributes: { commands: [{ icon: '' }] } })).toBeUndefined();
  });
});

describe('pickCatalogText', () => {
  it('returns the plain string as-is (single-locale fallback)', () => {
    expect(pickCatalogText('DBML', 'en')).toBe('DBML');
    expect(pickCatalogText('DBML', 'ja')).toBe('DBML');
  });

  it('returns the exact locale when present', () => {
    expect(pickCatalogText({ zh: '富文本', en: 'Rich Text' }, 'zh')).toBe('富文本');
    expect(pickCatalogText({ zh: '富文本', en: 'Rich Text' }, 'en')).toBe('Rich Text');
  });

  it('falls back to zh (app fallbackLng) when the locale is missing', () => {
    expect(pickCatalogText({ zh: '富文本', en: 'Rich Text' }, 'ja')).toBe('富文本');
  });

  it('falls back to en when neither locale nor zh is present', () => {
    expect(pickCatalogText({ en: 'Rich Text' }, 'ja')).toBe('Rich Text');
    expect(pickCatalogText({ en: 'Rich Text' }, 'zh')).toBe('Rich Text');
  });

  it('falls back to the first available when only an unrelated locale is given', () => {
    expect(pickCatalogText({ es: 'Visor de archivos' }, 'de')).toBe('Visor de archivos');
  });

  it('returns undefined for nullish input', () => {
    expect(pickCatalogText(undefined, 'en')).toBeUndefined();
  });
});

describe('extension launch modes', () => {
  it('derives valid destinations from the same manifest read as the row icon', async () => {
    const page = { icon: 'page' };
    const popup = { ...page, popup: true };
    const tool = { window: true };
    const manifests = {
      dual: { pages: [page, popup] },
      pair: { pages: [page], tools: [tool] },
      main: { pages: [page], tools: [{ window: false }] },
      sandbox: { pages: [popup], tools: [tool] },
      none: { pages: [{ popup: true }] },
    };
    const previous = useExtensionStore.getState();
    const mock = vi.mocked(invoke);
    mock.mockImplementation(async (command, args) => {
      if (command === 'list_extensions') {
        return Object.keys(manifests).map((id) => ({
          id, tier: id === 'sandbox' ? 'sandbox' : 'trusted', enabled: true, trusted: true,
        }));
      }
      const { id } = args as { id: keyof typeof manifests };
      return JSON.stringify({ contributes: manifests[id] });
    });
    try {
      await previous.refresh();
      const rows = useExtensionStore.getState().rows.filter((row) => !row.builtin);
      expect(Object.fromEntries(rows.map((row) => [row.entry.id, row.openMode]))).toEqual({
        dual: 'both', pair: 'both', main: 'main', sandbox: 'popup', none: undefined,
      });
    } finally {
      mock.mockReset();
      useExtensionStore.setState(previous);
    }
  });
});
