import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import script from '../../../../src-tauri/src/commands/browser_action.js?raw';

// Execute the actual fixed function that the native command injects.
const run = new Function('origin', 'args', 'return (' + script + ')(origin, args)');

beforeEach(() => {
  document.body.innerHTML = '<input type="search" placeholder="Search"><input type="password" value="secret"><button>Go</button><a href="https://other.example/">Other</a>';
  Object.defineProperty(document.body, 'innerText', { configurable: true, value: 'Go' });
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([new DOMRect()] as unknown as DOMRectList);
  document.querySelector('button')!.scrollIntoView = vi.fn();
});

afterEach(() => {
  document.body.replaceChildren();
  Reflect.deleteProperty(document.body, 'innerText');
  vi.restoreAllMocks();
});

it('opens, reads, fills and clicks visible controls without returning field values', () => {
  const page = run(location.origin, { action: 'open' });
  expect(page.elements).toHaveLength(3);
  expect(JSON.stringify(page)).not.toContain('secret');
  expect(run(location.origin, { action: 'fill', id: 0, text: 'sample' })).toEqual({ ok: true });
  expect(document.querySelector('input')!.value).toBe('sample');
  expect(JSON.stringify(run(location.origin, { action: 'read' }))).not.toContain('sample');
  const click = vi.fn();
  document.querySelector('button')!.onclick = click;
  expect(run(location.origin, { action: 'click', id: 1 })).toEqual({ ok: true });
  expect(click).toHaveBeenCalledOnce();
  const scroll = vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
  run(location.origin, { action: 'scroll', pixels: 9999 });
  expect(scroll).toHaveBeenCalledWith(0, 3000);
});

it('rejects cross-origin reads, external links and arbitrary actions', () => {
  expect(run('https://another.example', { action: 'read' })).toHaveProperty('error');
  expect(run(location.origin, { action: 'click', id: 2 })).toHaveProperty('error');
  expect(run(location.origin, { action: 'eval', id: 0 })).toHaveProperty('error');
});
