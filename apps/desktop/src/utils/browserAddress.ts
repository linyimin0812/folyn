export const BROWSER_HOME_URL = 'about:blank';

/** Resolve only on explicit submission. Never send unsupported URLs or
 * incomplete local addresses to a search engine. */
export function resolveBrowserAddress(input: string): string | null {
  const value = input.trim();
  if (!value || /[\u0000-\u001f\\]/.test(value)) return null;
  const explicit = /^https?:\/\//i.test(value);
  const authority = value.split(/[/?#]/, 1)[0];
  const local = /^(?:localhost|[\w.-]+\.localhost|\d{1,3}(?:\.\d{1,3}){3}|\[[\da-f:]+\])(?::|$)/i.test(authority);
  const hostPort = /^[\w.-]+\.[\w-]+:\d+$/.test(authority);
  const domain = /^[^\s:]+\.[^\s.:]+(?::\d*)?$/.test(authority);
  if (!explicit && !local && !hostPort && !domain) {
    if (/^[a-z][\w+.-]*:|^[/~]|^\S+@\S+$/i.test(value)) return null;
    const search = new URL('https://www.google.com/search');
    search.searchParams.set('q', value);
    return search.href;
  }
  try {
    const url = new URL(explicit ? value : `${local || hostPort ? 'http' : 'https'}://${value}`);
    if (url.username || url.password || ['tauri.localhost', 'asset.localhost'].includes(url.hostname)) return null;
    return url.href;
  } catch {
    return null;
  }
}

/** A page can supply arbitrary metadata. Only accept web addresses and
 * small inline images, never app protocols, credentials or local assets. */
export function pageIcons(page: string, declarations: unknown[]): string[] {
  if (!/^https?:\/\//i.test(page) || !resolveBrowserAddress(page)) return [];
  const icons = new Set<string>();
  for (const value of declarations.slice(0, 4)) {
    if (typeof value !== 'string' || value.length > 32768) continue;
    if (/^data:image\/(png|gif|webp|jpeg|x-icon|vnd\.microsoft\.icon|svg\+xml)[;,]/i.test(value)) {
      icons.add(value);
    } else if (/^https?:\/\//i.test(value)) {
      const icon = resolveBrowserAddress(value);
      if (icon) icons.add(icon);
    }
  }
  icons.add(new URL('/favicon.ico', page).href);
  return [...icons];
}
