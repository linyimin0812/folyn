import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup, waitFor } from '@testing-library/react';
import { PetMascot } from './PetMascot';
import { usePetStore } from '@/store/petStore';

afterEach(() => {
  cleanup();
  usePetStore.setState({ petIconSource: 'builtin', petIconPath: '' });
  vi.unstubAllGlobals();
});

function stubPetHtmlFetch(html: string) {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => html,
    }),
  );
}

describe('PetMascot', () => {
  const STATES = ['idle', 'hover', 'drag', 'click'] as const;

  it('renders the bundled HTML robot as the default icon in a sandboxed iframe', () => {
    const { container } = render(<PetMascot state="idle" />);
    const frame = container.querySelector('.pet-mascot') as HTMLIFrameElement | null;
    expect(frame).toBeTruthy();
    expect(frame?.tagName.toLowerCase()).toBe('iframe');
    expect(frame?.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame?.style.pointerEvents).toBe('none');
    const srcdoc = frame?.getAttribute('srcdoc') ?? '';
    expect(srcdoc).toContain('class="pet"');
    expect(srcdoc).toContain('ResizeObserver');
    expect(srcdoc).toContain('data-pet-state');
    expect(srcdoc).not.toContain('transform: scale(tan(');
  });

  it.each(STATES)('applies the is-%s state class to the mascot root', (state) => {
    const { container } = render(<PetMascot state={state} />);
    const root = container.querySelector('.pet-mascot');
    expect(root?.getAttribute('class')).toContain(`is-${state}`);
  });

  it('renders a custom image icon as an img', () => {
    usePetStore.setState({ petIconSource: 'custom', petIconPath: '/Users/me/pet.png' });
    const { container } = render(<PetMascot state="idle" />);
    const img = container.querySelector('.pet-mascot') as HTMLImageElement | null;
    expect(img?.tagName.toLowerCase()).toBe('img');
    expect(img?.getAttribute('src')).toContain('pet.png');
    expect(img?.className).toContain('is-img');
  });

  it('renders an HTML custom icon in a sandboxed, pointer-transparent iframe', async () => {
    usePetStore.setState({ petIconSource: 'custom', petIconPath: '/Users/me/pet.html' });
    stubPetHtmlFetch(
      '<!doctype html><html><head><title>Pet</title></head><body><div class="pet">robot</div></body></html>',
    );
    const { container } = render(<PetMascot state="hover" />);

    await waitFor(() => expect(container.querySelector('iframe')).toBeTruthy());
    const frame = container.querySelector('iframe') as HTMLIFrameElement;
    const srcdoc = frame.getAttribute('srcdoc') ?? '';

    // Only scripts are allowed: no same-origin access, no top navigation/forms.
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame.className).toContain('pet-mascot');
    expect(frame.className).toContain('is-hover');
    expect(frame.style.pointerEvents).toBe('none');
    expect(srcdoc).toContain('<div class="pet">robot</div>');
    expect(srcdoc).toContain('Content-Security-Policy');
    expect(srcdoc).toContain('background:transparent');
    expect(srcdoc).toContain('data-pet-state');
    expect(srcdoc).toContain('--pet-size');
  });

  it('renders a TSX custom icon through the sandboxed iframe', async () => {
    usePetStore.setState({ petIconSource: 'custom', petIconPath: '/Users/me/pet.tsx' });
    stubPetHtmlFetch('export default function Pet() { return <div>Pet!</div>; }');
    const { container } = render(<PetMascot state="idle" />);

    await waitFor(() => expect(container.querySelector('iframe')).toBeTruthy(), { timeout: 5000 });
    const srcdoc = container.querySelector('iframe')?.getAttribute('srcdoc') ?? '';
    expect(srcdoc).toContain('<div id="root"></div>');
    expect(srcdoc).toContain('React.createElement');
    expect(srcdoc).toContain('Pet!');
  });

  it('falls back to builtin when an HTML icon cannot be loaded', async () => {
    usePetStore.setState({ petIconSource: 'custom', petIconPath: '/Users/me/missing.html' });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('nope')));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { container } = render(<PetMascot state="idle" />);
      await waitFor(() => expect(usePetStore.getState().petIconSource).toBe('builtin'));
      expect(usePetStore.getState().petIconPath).toBe('');
      await waitFor(() => {
        const frame = container.querySelector('iframe.pet-mascot');
        expect(frame?.getAttribute('srcdoc')).toContain('class="pet"');
      });
    } finally {
      warn.mockRestore();
    }
  });
});
