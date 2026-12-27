// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { buildCommentBridgeScript, injectPreviewBootstrap } from './injectPreviewBootstrap';

describe('HTML preview comment bridge', () => {
  it('injects the bridge only when a comment channel is provided', () => {
    const without = injectPreviewBootstrap('<p>hello</p>');
    const withChannel = injectPreviewBootstrap('<p>hello</p>', { commentChannel: 'chan-1' });
    const docWithout = new DOMParser().parseFromString(without, 'text/html');
    const docWith = new DOMParser().parseFromString(withChannel, 'text/html');
    expect(docWithout.querySelector('script[data-folyn-preview="comments"]')).toBeNull();
    const script = docWith.querySelector('script[data-folyn-preview="comments"]');
    expect(script).not.toBeNull();
    expect(script?.textContent).toContain('chan-1');
    expect(script?.textContent).toContain('folyn-html-preview');
    expect(script?.textContent).toContain('folyn-comments-host');
    // Still no same-origin escalation surface.
    expect(withChannel).toContain('<p>hello</p>');
  });

  it('produces syntactically valid inline bridge script', () => {
    const script = buildCommentBridgeScript('chan-2');
    expect(() => new Function(script)).not.toThrow();
    expect(script).toContain('collectTextIndex');
    expect(script).toContain('offsetForBoundary');
    expect(script).toContain('rangeFromOffsets');
  });
});

describe('HTML block picking gestures', () => {
  it('leaves native selection alone, picks one block and restores page clicks', async () => {
    const frame = document.createElement('iframe');
    document.body.appendChild(frame);
    const win = frame.contentWindow!;
    const doc = win.document;
    doc.body.innerHTML = '<p>前文</p><p>状态 <a href="#next"><strong>待审</strong></a>。</p><p>后文</p>';
    const target = doc.querySelector('strong')!;
    const messages: Array<{ type: string; start?: number; end?: number }> = [];
    const host = { postMessage: (message: typeof messages[number]) => messages.push(message) };
    Object.defineProperty(win, 'parent', { value: host, configurable: true });
    const send = (enabled: boolean) => {
      const event = new MessageEvent('message', {
        data: { source: 'folyn-comments-host', channel: 'picker', type: 'pick-mode', enabled },
      });
      Object.defineProperty(event, 'source', { value: host });
      win.dispatchEvent(event);
    };
    try {
      const run = new Function('window', 'document', 'Element', 'getComputedStyle', 'setTimeout', buildCommentBridgeScript('picker'));
      run(win, doc, doc.defaultView!.Element, win.getComputedStyle.bind(win), win.setTimeout.bind(win));
      const selection = win.getSelection()!;
      selection.selectAllChildren(target);
      target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      await new Promise((resolve) => win.setTimeout(resolve, 0));
      expect(selection.toString()).toBe('待审');
      expect(messages.map((m) => m.type)).toEqual(['ready', 'text']);
      let clicks = 0;
      target.addEventListener('click', (event) => { event.preventDefault(); clicks++; });
      send(true);
      target.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
      expect(doc.querySelector('[data-folyn-pick-target]')).toBe(target.closest('p'));
      target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 135, clientY: 57 }));
      expect(clicks).toBe(0);
      expect(messages.at(-1)).toMatchObject({ type: 'block', start: 2, end: 8, x: 135, y: 57 });
      expect(doc.querySelector('[data-folyn-pick-target]')).toBeNull();
      target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      expect(clicks).toBe(1);
      send(true);
      target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }));
      expect(messages.at(-1)?.type).toBe('cancel-pick');
      expect(doc.body.hasAttribute('data-folyn-picking')).toBe(false);
    } finally {
      frame.remove();
    }
  });
});
