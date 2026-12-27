// Called only in the dedicated native view. Arguments are JSON data.
function browserAction(origin, args) {
  if (location.origin !== origin) return { error: 'Origin changed. Stop.' };
  if (!document.body || document.readyState === 'loading') return { error: 'Page loading. Read again.' };
  const targets = Array.from(document.querySelectorAll(
    'a[href],button,input,textarea,[role="button"]'
  )).filter(el => el.getClientRects().length && !el.disabled && !el.matches(
    'input[type="password"],input[type="file"],[autocomplete*="password"],[autocomplete="one-time-code"],[autocomplete^="cc-"]'
  )).slice(0, 100);
  if (args.action === 'open' || args.action === 'read') {
    return {
      title: document.title.slice(0, 160),
      text: document.body.innerText.slice(0, 6000),
      elements: targets.map((el, id) => ({
        id, tag: el.localName,
        label: (el.getAttribute('aria-label') || el.placeholder || el.innerText || el.name || '').trim().slice(0, 100),
      })),
    };
  }
  if (args.action === 'scroll' && Number.isInteger(args.pixels)) {
    window.scrollBy(0, Math.max(-3000, Math.min(3000, args.pixels)));
    return { ok: true };
  }
  const el = Number.isInteger(args.id) && targets[args.id];
  if (!el) return { error: 'Unknown element' };
  if (args.action === 'click') {
    if (el.href && new URL(el.href).origin !== origin) return { error: 'Link leaves the approved site' };
    el.scrollIntoView({ block: 'center' });
    el.click();
    return { ok: true };
  }
  if (args.action === 'fill' && typeof args.text === 'string' && args.text.length <= 2000 &&
      !el.readOnly && (el instanceof HTMLTextAreaElement ||
      (el instanceof HTMLInputElement && ['text', 'search', 'email', 'url', 'tel'].includes(el.type)))) {
    const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, args.text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true };
  }
  return { error: 'Unsupported action or field' };
}
