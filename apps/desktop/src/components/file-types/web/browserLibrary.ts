import { create } from 'zustand';
import { resolveBrowserAddress } from '@/utils/browserAddress';

export interface BrowserLink {
  url: string;
  title: string;
}

type Collection = 'history' | 'bookmarks';
const storageKey = (key: Collection) => `folyn:browser:${key}`;

// Never turn an imported relative URL, unsupported scheme or credential into a search.
function link(url: string, title?: string): BrowserLink | null {
  if (!/^https?:\/\//i.test(url)) return null;
  const href = resolveBrowserAddress(url);
  if (!href) return null;
  return { url: href, title: title?.trim() || new URL(href).host };
}

function read(key: Collection): BrowserLink[] {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(storageKey(key)) ?? '[]');
    if (!Array.isArray(saved)) return [];
    return saved.flatMap(item => {
      if (typeof item?.url !== 'string' || typeof item.title !== 'string') return [];
      return link(item.url, item.title) ?? [];
    });
  } catch {
    return [];
  }
}

interface BrowserLibrary {
  history: BrowserLink[];
  bookmarks: BrowserLink[];
  visit: (url: string) => void;
  bookmark: (url: string) => void;
  importBookmarks: (html: string) => number;
  mergeBookmarks: (entries: BrowserLink[]) => number;
  remove: (key: Collection, url: string) => void;
  clearHistory: () => void;
}

export const useBrowserLibrary = create<BrowserLibrary>((set, get) => {
  function save(key: Collection, items: BrowserLink[]) {
    try {
      window.localStorage.setItem(storageKey(key), JSON.stringify(items));
    } catch {
      // Private storage and quota limits still allow in-session browsing.
    }
    set(key === 'history' ? { history: items } : { bookmarks: items });
  }

  return {
    history: read('history'),
    bookmarks: read('bookmarks'),
    visit(url) {
      const page = link(url);
      if (!page) return;
      save('history', [page, ...get().history.filter(item => item.url !== page.url)].slice(0, 500));
    },
    bookmark(url) {
      const page = link(url);
      if (!page || get().bookmarks.some(item => item.url === page.url)) return;
      save('bookmarks', [page, ...get().bookmarks]);
    },
    importBookmarks(html) {
      // Template contents stay inert. Read only the literal href and plain text.
      const template = document.createElement('template');
      template.innerHTML = html;
      const entries = Array.from(template.content.querySelectorAll('a[href]'), anchor => ({
        url: anchor.getAttribute('href')!.trim(),
        title: anchor.textContent ?? '',
      }));
      return get().mergeBookmarks(entries);
    },
    mergeBookmarks(entries) {
      const known = new Set(get().bookmarks.map(item => item.url));
      const added: BrowserLink[] = [];
      for (const { url, title } of entries) {
        const page = link(url, title);
        if (page && !known.has(page.url)) {
          added.push(page);
          known.add(page.url);
        }
      }
      if (added.length) save('bookmarks', [...get().bookmarks, ...added]);
      return added.length;
    },
    remove(key, url) {
      save(key, get()[key].filter(item => item.url !== url));
    },
    clearHistory: () => save('history', []),
  };
});
