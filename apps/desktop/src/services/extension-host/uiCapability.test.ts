import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { waitFor } from '@testing-library/react';
import { emit } from '@tauri-apps/api/event';
import type { ExtensionManifest } from 'folyn-extension-sdk';
import { useNavStore } from '@/store/navStore';
import { buildExtensionUi } from './uiCapability';

const emitMock = emit as unknown as import('vitest').Mock;

const manifest = {
  id: 'demo-ext',
  name: 'Demo',
  version: '0.1.0',
  tier: 'trusted',
  main: 'dist/index.js',
} as ExtensionManifest;

beforeEach(() => {
  emitMock.mockClear();
  document.documentElement.classList.remove('is-extension-tool-window');
  useNavStore.setState({ currentPage: 'editor', settingsTab: 'appearance' });
});

afterEach(() => {
  document.documentElement.classList.remove('is-extension-tool-window');
});

describe('uiCapability.openSettings', () => {
  it('navigates the main-window nav store in the main realm', () => {
    const ui = buildExtensionUi(manifest);
    ui.openSettings();
    expect(useNavStore.getState().currentPage).toBe('settings');
    expect(useNavStore.getState().settingsTab).toBe('models');
    expect(emitMock).not.toHaveBeenCalled();
    ui.dispose();
  });

  it('hops to the main window through pet://menu-action in the extension popup realm', async () => {
    document.documentElement.classList.add('is-extension-tool-window');
    const ui = buildExtensionUi(manifest);
    ui.openSettings();
    await waitFor(() => {
      expect(emitMock).toHaveBeenCalledWith('pet://menu-action', {
        action: 'open-ai-settings',
      });
    });
    // The popup realm's own nav store must not be used as a local navigation.
    expect(useNavStore.getState().currentPage).toBe('editor');
    expect(useNavStore.getState().settingsTab).toBe('appearance');
    ui.dispose();
  });
});
