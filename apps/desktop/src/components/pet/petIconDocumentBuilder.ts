import {
  PET_ICON_ERROR_SOURCE,
  PET_ICON_SIZE_VARIABLE,
  PET_ICON_STATE_ATTRIBUTE,
  PET_ICON_STATE_MESSAGE,
  PET_ICON_STATES,
} from './petIconProtocol';

/**
 * Documents for HTML / React-component pet icons.
 *
 * Both formats are rendered inside a `sandbox="allow-scripts"` iframe (opaque
 * origin): the icon can animate, but it cannot reach the host DOM or the
 * Tauri window. The host reads the source through the asset protocol and
 * injects the produced document via `srcDoc`.
 *
 * Pure string builders live here so they can be unit-tested without a DOM.
 */

export interface PetIconDocumentOptions {
  /** Directory URL of the icon file (`.../pet.html` → `.../`). Relative
   *  script/style/img refs in the icon resolve through the injected `<base>`. */
  baseUrl?: string;
  /** React UMD sources (only for component documents). */
  reactUmd?: string;
  reactDomUmd?: string;
}

/**
 * No network access from an icon. Inline scripts/styles keep HTML/CSS/JS
 * animations working; asset: and http://asset.localhost cover the Tauri asset
 * protocol on macOS/Linux and Windows. `connect-src 'none'` also cuts off
 * fetch/XHR to the Tauri IPC protocol.
 */
const PET_ICON_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' asset: http://asset.localhost https://asset.localhost",
  "style-src 'unsafe-inline' asset: http://asset.localhost https://asset.localhost",
  "img-src data: blob: asset: http://asset.localhost https://asset.localhost",
  "font-src data: asset: http://asset.localhost https://asset.localhost",
  "media-src data: blob: asset: http://asset.localhost https://asset.localhost",
  "connect-src 'none'",
].join('; ');

/** Transparent, edge-to-edge canvas. Author CSS that comes later in the
 *  document can still override any of these rules. */
const PET_ICON_HOST_STYLE =
  'html,body{margin:0;padding:0;width:100%;height:100%;background:transparent;overflow:hidden}';

const PET_ICON_COMPONENT_STYLE =
  `${PET_ICON_HOST_STYLE}#root{width:100%;height:100%;display:flex;align-items:center;justify-content:center}`;

/**
 * Host bridge injected before the icon's own markup. It
 *  - reflects host state onto `<html>` (`data-pet-state` + `--pet-size`),
 *  - exposes `window.__folynPetIcon` for React components / advanced JS icons,
 *  - reports runtime errors to the host so it can fall back to the builtin icon.
 * `window.parent` is the host; a foreign frame cannot forge its source.
 */
function buildHostBridge(): string {
  return `(function () {
  var STATES = ${JSON.stringify(PET_ICON_STATES)};
  var state = "idle";
  var size = (typeof window.innerWidth === "number" && window.innerWidth > 0) ? window.innerWidth : null;
  var listeners = [];
  function apply() {
    var root = document.documentElement;
    if (root) {
      root.setAttribute("${PET_ICON_STATE_ATTRIBUTE}", state);
      if (size !== null) root.style.setProperty("${PET_ICON_SIZE_VARIABLE}", size + "px");
    }
    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i]({ state: state, size: size }); } catch (_) {}
    }
  }
  function setState(nextState, nextSize) {
    if (typeof nextState === "string" && STATES.indexOf(nextState) !== -1) state = nextState;
    if (typeof nextSize === "number" && isFinite(nextSize) && nextSize > 0) size = nextSize;
    apply();
  }
  function report(message) {
    try {
      window.parent.postMessage({ source: "${PET_ICON_ERROR_SOURCE}", error: String(message || "Pet icon failed") }, "*");
    } catch (_) {}
  }
  window.addEventListener("message", function (event) {
    if (event.source !== window.parent) return;
    var data = event.data;
    if (!data || data.type !== "${PET_ICON_STATE_MESSAGE}") return;
    setState(data.state, data.size);
  });
  window.addEventListener("error", function (event) {
    report((event && event.error && event.error.stack) || (event && event.message) || "Pet icon error");
  });
  window.addEventListener("unhandledrejection", function (event) {
    var reason = event && event.reason;
    report((reason && (reason.stack || reason.message)) || reason || "Pet icon rejected");
  });
  window.__folynPetIcon = {
    getState: function () { return state; },
    getSize: function () { return size; },
    subscribe: function (listener) {
      listeners.push(listener);
      return function () {
        var index = listeners.indexOf(listener);
        if (index !== -1) listeners.splice(index, 1);
      };
    },
    reportError: report
  };
  apply();
})();`;
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeInlineScript(code: string): string {
  return code.replace(/<\/script/gi, '<\\/script');
}

function hostHeadTags(source: string, options: PetIconDocumentOptions, style: string): string {
  const baseTag =
    options.baseUrl && !/<base\b/i.test(source)
      ? `<base href="${escapeAttr(options.baseUrl)}">`
      : '';
  return (
    baseTag +
    `<meta http-equiv="Content-Security-Policy" content="${escapeAttr(PET_ICON_CSP)}">` +
    `<style>${style}</style>`
  );
}

/** Insert `extra` at the very start of the document's head without reparsing
 *  or serialising the author's markup. */
function injectIntoHead(source: string, extra: string): string {
  const head = /<head\b[^>]*>/i.exec(source);
  if (head) {
    const at = head.index + head[0].length;
    return source.slice(0, at) + extra + source.slice(at);
  }
  const html = /<html\b[^>]*>/i.exec(source);
  if (html) {
    const at = html.index + html[0].length;
    return source.slice(0, at) + `<head>${extra}</head>` + source.slice(at);
  }
  // Fragment. Keep a leading doctype first so standards mode is preserved.
  const doctype = /^\s*<!doctype\b[^>]*>/i.exec(source);
  if (doctype) return source.slice(0, doctype[0].length) + extra + source.slice(doctype[0].length);
  return extra + source;
}

export function buildPetHtmlDocument(source: string, options: PetIconDocumentOptions = {}): string {
  const head =
    hostHeadTags(source, options, PET_ICON_HOST_STYLE) +
    `<script>${escapeInlineScript(buildHostBridge())}</script>`;
  return injectIntoHead(source, head);
}

/**
 * Compile a single-file TSX/JSX icon to CommonJS-style JS. Imports are left as
 * `require(...)` calls; the generated iframe bootstrap supplies a tiny
 * allow-list (`react`, `react-dom`). No type-checking or bundling.
 */
export async function compilePetComponent(source: string): Promise<string> {
  const { transform } = await import('sucrase');
  return transform(source, {
    transforms: ['typescript', 'jsx', 'imports'],
    jsxRuntime: 'classic',
    production: true,
  }).code;
}

const PET_COMPONENT_BOOTSTRAP = `(function () {
  try {
    var host = window.__folynPetIcon;
    function require(name) {
    if (name === 'react') return window.React;
    if (name === 'react-dom' || name === 'react-dom/client') return window.ReactDOM;
    throw new Error('Pet icon components may only import react / react-dom: ' + name);
  }
    var module = { exports: {} };
    var exports = module.exports;
    (function (module, exports, require) {
      __PET_ICON_COMPONENT_SOURCE__
    })(module, exports, require);
    var exported = module.exports;
    var component = null;
    if (typeof exported === 'function') {
      component = exported;
    } else if (exported) {
      component = exported.default || null;
      if (!component) {
        var names = Object.keys(exported).filter(function (key) {
          return key !== '__esModule' && typeof exported[key] === 'function';
        });
        if (names.length === 1) component = exported[names[0]];
      }
    }
    if (!component || (typeof component !== 'function' && typeof component !== 'object')) {
      throw new Error('Pet icon component must default-export a React component');
    }
    var root = window.ReactDOM.createRoot(document.getElementById('root'));
    function render() {
      root.render(window.React.createElement(component, {
        state: host.getState(),
        size: host.getSize()
      }));
    }
    host.subscribe(render);
    render();
  } catch (error) {
    try {
      window.__folynPetIcon.reportError((error && error.stack) || error);
    } catch (_) {}
  }
})();`;

export function buildPetComponentDocument(
  compiledSource: string,
  options: PetIconDocumentOptions = {},
): string {
  const reactUmd = options.reactUmd ?? '';
  const reactDomUmd = options.reactDomUmd ?? '';
  const bootstrap = PET_COMPONENT_BOOTSTRAP.replace(
    '__PET_ICON_COMPONENT_SOURCE__',
    () => `\n${escapeInlineScript(compiledSource)}\n`,
  );
  const head =
    `<meta charset="utf-8">` +
    hostHeadTags('<html>', options, PET_ICON_COMPONENT_STYLE) +
    `<script>${escapeInlineScript(buildHostBridge())}</script>`;
  return [
    '<!doctype html>',
    '<html>',
    `<head>${head}</head>`,
    '<body>',
    '<div id="root"></div>',
    `<script>${escapeInlineScript(reactUmd)}</script>`,
    `<script>${escapeInlineScript(reactDomUmd)}</script>`,
    `<script>${escapeInlineScript(bootstrap)}</script>`,
    '</body>',
    '</html>',
  ].join('\n');
}

/** Directory URL for the asset URL Tauri produces for an icon file. The real
 *  URL percent-encodes the whole path (`%2F` separators); the test mock keeps
 *  literal slashes. Support both. */
export function petIconBaseUrl(fileUrl: string): string | undefined {
  const encoded = Math.max(
    fileUrl.lastIndexOf('%2F'),
    fileUrl.lastIndexOf('%2f'),
    fileUrl.lastIndexOf('%5C'),
    fileUrl.lastIndexOf('%5c'),
  );
  if (encoded >= 0) return fileUrl.slice(0, encoded + 3);
  const schemeEnd = fileUrl.indexOf('://');
  const slash = fileUrl.lastIndexOf('/');
  if (schemeEnd >= 0 && slash > schemeEnd + 2) return fileUrl.slice(0, slash + 1);
  return undefined;
}

/** Read the icon source via the asset protocol and produce its sandboxed
 *  document. Throws when the file cannot be read or the component cannot be
 *  compiled; the caller falls back to the builtin icon. */
export async function loadPetIconDocument(
  path: string,
  kind: 'html' | 'component',
): Promise<string> {
  const { convertFileSrc } = await import('@tauri-apps/api/core');
  const fileUrl = convertFileSrc(path);
  const response = await fetch(fileUrl);
  if (!response.ok) throw new Error(`Pet icon request failed: ${response.status}`);
  const source = await response.text();
  const baseUrl = petIconBaseUrl(fileUrl);
  if (kind === 'html') return buildPetHtmlDocument(source, { baseUrl });
  const compiled = await compilePetComponent(source);
  const [react, reactDom] = await Promise.all([
    import('@/assets/vendor/react/react.production.min.js?raw'),
    import('@/assets/vendor/react-dom/react-dom.production.min.js?raw'),
  ]);
  return buildPetComponentDocument(compiled, {
    baseUrl,
    reactUmd: react.default,
    reactDomUmd: reactDom.default,
  });
}
