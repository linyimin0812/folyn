import { JSDOM } from 'jsdom';
import reactUmd from '@/assets/vendor/react/react.production.min.js?raw';
import reactDomUmd from '@/assets/vendor/react-dom/react-dom.production.min.js?raw';
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  buildPetComponentDocument,
  buildPetHtmlDocument,
  compilePetComponent,
  loadPetIconDocument,
  petIconBaseUrl,
} from './petIconDocumentBuilder';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('petIconBaseUrl', () => {
  it('derives the directory from Tauri’s percent-encoded asset URL', () => {
    expect(petIconBaseUrl('asset://localhost/%2FUsers%2Fme%2F.folyn%2Fpet.html')).toBe(
      'asset://localhost/%2FUsers%2Fme%2F.folyn%2F',
    );
  });

  it('derives the directory from a literal-slash URL (tests / web preview)', () => {
    expect(petIconBaseUrl('asset://localhost//Users/me/pet.html')).toBe(
      'asset://localhost//Users/me/',
    );
  });

  it('handles Windows asset URLs and returns undefined for bare URLs', () => {
    expect(petIconBaseUrl('http://asset.localhost/C%3A%5CUsers%5Cme%5Cpet.html')).toBe(
      'http://asset.localhost/C%3A%5CUsers%5Cme%5C',
    );
    expect(petIconBaseUrl('asset://localhost/')).toBe('asset://localhost/');
    expect(petIconBaseUrl('not-a-url')).toBeUndefined();
  });
});

describe('buildPetHtmlDocument', () => {
  const PET_HTML = [
    '<!doctype html>',
    '<html><head><title>Pet</title>',
    '<style>.pet { color: teal; }</style>',
    '</head><body><div class="pet">hi</div></body></html>',
  ].join('');

  it('injects a CSP, transparency style, error reporter and base into head', () => {
    const doc = buildPetHtmlDocument(PET_HTML, { baseUrl: 'asset://localhost/%2Ftmp%2F' });
    expect(doc).toContain('<base href="asset://localhost/%2Ftmp%2F">');
    expect(doc).toContain('Content-Security-Policy');
    expect(doc).toContain("connect-src 'none'");
    expect(doc).toContain('background:transparent');
    expect(doc).toContain('folyn-pet-icon');
    expect(doc).toContain('data-pet-state');
    expect(doc).toContain('--pet-size');
    expect(doc).toContain('folyn-pet-icon:state');
    expect(doc).toContain('<title>Pet</title>');
    expect(doc).toContain('.pet { color: teal; }');
    // Injected before the author's own styles/scripts.
    expect(doc.indexOf('Content-Security-Policy')).toBeLessThan(doc.indexOf('<title>Pet</title>'));
  });

  it('does not add a second base when the author already declared one', () => {
    const doc = buildPetHtmlDocument('<html><head><base href="https://example.com/"></head><body></body></html>', {
      baseUrl: 'asset://localhost/%2Ftmp%2F',
    });
    expect(doc.match(/<base\b/gi)).toHaveLength(1);
    expect(doc).toContain('https://example.com/');
  });

  it('adds a head to documents that have <html> but no <head>', () => {
    const doc = buildPetHtmlDocument('<html><body>hi</body></html>');
    expect(doc).toContain('<html><head>');
    expect(doc).toContain('<body>hi</body>');
  });

  it('keeps a leading doctype first for fragments', () => {
    const doc = buildPetHtmlDocument('<!doctype html><div>hi</div>');
    expect(doc.startsWith('<!doctype html>')).toBe(true);
    expect(doc).toContain('<div>hi</div>');
  });

  it('escapes the base URL attribute', () => {
    const doc = buildPetHtmlDocument('<html><head></head></html>', { baseUrl: 'x"><script>alert(1)</script>' });
    expect(doc).not.toContain('x"><script>');
    expect(doc).toContain('x&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;');
  });
});

describe('compilePetComponent', () => {
  it('compiles TSX to React.createElement calls and keeps the default export', async () => {
    const code = await compilePetComponent(
      'import { useState } from "react";\n' +
        'export default function Pet() {\n' +
        '  const [n] = useState(0);\n' +
        '  return <div style={{ fontSize: 40 }}>{n} pet</div>;\n' +
        '}',
    );
    expect(code).toContain('React.createElement');
    expect(code).toContain('_react.useState');
    expect(code).toContain('exports.default = Pet');
  });

  it('rejects invalid syntax', async () => {
    await expect(compilePetComponent('export default function ( {')).rejects.toThrow();
  });
});

describe('buildPetComponentDocument', () => {
  it('embeds React, the component and the bootstrap', () => {
    const doc = buildPetComponentDocument('exports.default = function Pet(){ return null; };', {
      reactUmd: 'window.React = {};',
      reactDomUmd: 'window.ReactDOM = {};',
      baseUrl: 'asset://localhost/%2Ftmp%2F',
    });
    expect(doc).toContain('<div id="root"></div>');
    expect(doc).toContain('window.React = {};');
    expect(doc).toContain('window.ReactDOM = {};');
    expect(doc).toContain('exports.default = function Pet(){ return null; };');
    expect(doc).toContain('createRoot');
    expect(doc).toContain('data-pet-state');
    expect(doc).toContain('--pet-size');
    expect(doc).toContain('<base href="asset://localhost/%2Ftmp%2F">');
    expect(doc).not.toContain('__PET_ICON_COMPONENT_SOURCE__');
  });

  it('escapes closing script tags in embedded sources', () => {
    const doc = buildPetComponentDocument('const s = "</script>";', {
      reactUmd: 'var a = "</script>";',
      reactDomUmd: '',
    });
    // Each embedded script has exactly one real closing tag; the payload is escaped.
    const firstScript = doc.slice(doc.indexOf('<script>') + 8);
    expect(firstScript.slice(0, firstScript.indexOf('</script>'))).not.toContain('"</script>');
    expect(doc).toContain('<\\/script>');
    expect(doc.match(/<\/script>/g)?.length).toBe(4);
  });
});

describe('HTML document state bridge', () => {
  it('reflects host state messages onto <html> and the JS API', async () => {
    const doc = buildPetHtmlDocument('<html><head></head><body><div id="pet"></div></body></html>');
    const dom = new JSDOM(doc, { runScripts: 'dangerously', pretendToBeVisual: true });
    try {
      const win = dom.window;
      expect(win.document.documentElement.getAttribute('data-pet-state')).toBe('idle');
      win.dispatchEvent(
        new win.MessageEvent('message', {
          data: { type: 'folyn-pet-icon:state', state: 'hover', size: 72 },
          source: win,
        }),
      );
      expect(win.document.documentElement.getAttribute('data-pet-state')).toBe('hover');
      expect(win.document.documentElement.style.getPropertyValue('--pet-size')).toBe('72px');
      const api = (win as unknown as {
        __folynPetIcon: { getState: () => string; getSize: () => number | null };
      }).__folynPetIcon;
      expect(api.getState()).toBe('hover');
      expect(api.getSize()).toBe(72);
    } finally {
      dom.window.close();
    }
  });
});

describe('component document runtime', () => {
  it('renders the default-exported component with working hooks', async () => {
    const compiled = await compilePetComponent(
      "import { useState } from 'react';\n" +
        'export default function Pet() {\n' +
        '  const [n] = useState(3);\n' +
        '  return <div>pet-{n}</div>;\n' +
        '}',
    );
    const doc = buildPetComponentDocument(compiled, { reactUmd, reactDomUmd });
    const dom = new JSDOM(doc, { runScripts: 'dangerously', pretendToBeVisual: true });
    try {
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(dom.window.document.getElementById('root')?.textContent).toBe('pet-3');
    } finally {
      dom.window.close();
    }
  });

  it('passes host state and size to the component as props', async () => {
    const compiled = await compilePetComponent(
      'export default function Pet({ state, size }) { return <div>{state}-{size}</div>; }',
    );
    const doc = buildPetComponentDocument(compiled, { reactUmd, reactDomUmd });
    const dom = new JSDOM(doc, { runScripts: 'dangerously', pretendToBeVisual: true });
    try {
      const win = dom.window;
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(win.document.getElementById('root')?.textContent).toBe(`idle-${win.innerWidth}`);
      win.dispatchEvent(
        new win.MessageEvent('message', {
          data: { type: 'folyn-pet-icon:state', state: 'drag', size: 90 },
          source: win,
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(win.document.getElementById('root')?.textContent).toBe('drag-90');
    } finally {
      dom.window.close();
    }
  });
});

describe('loadPetIconDocument', () => {
  it('reads an HTML icon through the asset protocol and injects its directory', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => '<html><head></head><body><div class="pet">robot</div></body></html>',
    });
    vi.stubGlobal('fetch', fetchMock);
    const doc = await loadPetIconDocument('/Users/me/pet.html', 'html');
    expect(fetchMock).toHaveBeenCalledWith('asset://localhost//Users/me/pet.html');
    expect(doc).toContain('<base href="asset://localhost//Users/me/">');
    expect(doc).toContain('<div class="pet">robot</div>');
  });

  it('reads and compiles a TSX icon through the asset protocol', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        text: async () => 'export default function Pet() { return <div>Pet!</div>; }',
      }),
    );
    const doc = await loadPetIconDocument('/Users/me/pet.tsx', 'component');
    expect(doc).toContain('<div id="root"></div>');
    expect(doc).toContain('createRoot');
    expect(doc).toContain('Pet!');
  });

  it('throws when the asset request is not ok', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 404, text: async () => '' }),
    );
    await expect(loadPetIconDocument('/Users/me/missing.html', 'html')).rejects.toThrow('404');
  });
});
