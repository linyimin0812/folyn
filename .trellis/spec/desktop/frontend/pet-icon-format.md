# Pet Icon Format Standard — v1

> Authoring and runtime contract for desktop pet icons — custom icons uploaded
> in Settings → Pet and the bundled default icon. This is the source of truth
> for icon authors and for the renderer. Keywords MUST / MUST NOT / SHOULD / MAY
> are normative.

Implementation: `apps/desktop/src/components/pet/petIconProtocol.ts`,
`petIconDocumentBuilder.ts`, `PetIconDocument.tsx`.

---

## 1. File format and runtime

A custom pet icon is **one file**. The final extension (case-insensitive)
selects the runtime:

| Extension | Format | Runtime |
|---|---|---|
| `png`, `jpg`, `jpeg`, `webp`, `svg`, `gif` | image | `<img>` (existing behaviour) |
| `html`, `htm` | HTML document | sandboxed iframe, document injected via `srcDoc` |
| `tsx`, `jsx` | React component | Sucrase-compiled, rendered with React 18 inside a sandboxed iframe |

- The upload gate copies only the selected file to
  `~/.folyn/pet-icon/pet-icon-<timestamp>.<ext>`. The file MUST be
  **self-contained**; sibling assets are not copied.
- Maximum file size: 10 MB.
- There is no manifest, no icon id, and no metadata file. The filename is
  presentation-neutral.
- Unknown extensions are not accepted by the upload picker. Persisted legacy
  custom icons keep rendering as images.
- The builtin default icon is `apps/desktop/src/assets/pet-icon.html` — the
  15:8 animated robot — rendered through the HTML path above. The old
  `pet.gif` bitmap is removed. The default is not selectable as a library file;
  `petIconSource: 'builtin'` renders it directly.

## 2. Canvas contract

- The icon is rendered into a **square transparent box** that is 36, 54, 72,
  90 or 108 CSS px wide (50 / 75 / 100 / 125 / 150 pet-size levels). Lay out
  against the viewport (`100vw` / `100%`, container queries) — do not assume a
  fixed 72 px canvas.
- Default test size is 72 px. The icon MUST stay recognizable at 36 px and
  crisp at 108 px. Prefer vector artwork (SVG / HTML / CSS / React); raster
  images are acceptable but can blur when scaled.
- The document canvas MUST be transparent. The host injects a baseline
  `html, body { margin: 0; padding: 0; width: 100%; height: 100%;
  background: transparent; overflow: hidden }`; author CSS may override it,
  but the area outside the artwork SHOULD remain transparent.
- Keep critical artwork inside the box with a small margin (about 4% of the
  box is recommended): the host applies its own hover / drag / click
  transforms (up to 1.08×) and the iframe clips at its box.
- Automatic animation is allowed. Icons SHOULD honour
  `prefers-reduced-motion: reduce` and MUST remain recognizable when
  animation is disabled.
- The icon MUST NOT rely on pointer input. The host sets
  `pointer-events: none` on the iframe and owns click / drag / hover /
  context-menu detection. Internal buttons / links are therefore unreachable.
- The icon MUST work at load time without any state message having arrived
  (the runtime starts at `idle`).

## 3. Host ↔ icon state protocol (v1)

The host owns the interaction state. On icon load and on every change it
posts:

```ts
window.postMessage(
  { type: 'folyn-pet-icon:state', state: 'idle' | 'hover' | 'drag' | 'click', size: number },
  '*',
)
```

`size` is the rendered box width in CSS px. The runtime applies every state
message to the icon document:

- `document.documentElement.dataset.petState` — `data-pet-state` attribute.
- `--pet-size` custom property on `<html>` — e.g. `72px`.

What the states mean:

| State | Meaning |
|---|---|
| `idle` | pointer is not over the pet; resting |
| `hover` | pointer is over the pet window |
| `drag` | the user is dragging the pet |
| `click` | transient click / squish feedback |

The icon MAY ignore state entirely; it is progressive feedback.

### HTML icons

Use the reflected DOM attributes and CSS:

```css
.pet { width: 100%; height: 100%; display: grid; place-items: center; }
html[data-pet-state="hover"] .pet { transform: scale(1.05); }
html[data-pet-state="drag"] .pet { rotate: -3deg; }
```

`--pet-size` is available for JS or `calc()` if a design must adapt:
`font-size: calc(var(--pet-size) * 0.5)`.

### React component icons

The component receives **props** and re-renders whenever the host state
changes:

```tsx
type PetProps = {
  state: 'idle' | 'hover' | 'drag' | 'click';
  size: number;
};

export default function Pet({ state, size }: PetProps) {
  return (
    <svg viewBox="0 0 100 100" style={{ width: '100%', height: '100%' }}>
      <circle cx="50" cy="50" r={state === 'hover' ? 34 : 30} fill="#3a6ef0" />
    </svg>
  );
}
```

Hook state is preserved across host state updates (the same root is
re-rendered with new props).

### Optional JS API (both formats)

`window.__folynPetIcon` exposes:

```ts
getState(): 'idle' | 'hover' | 'drag' | 'click'
getSize(): number | null
subscribe(listener: (s: { state: string; size: number | null }) => void): () => void
```

`subscribe` returns an unsubscribe function. HTML icons that need JS state
handling may use it; React icons should normally use props.

The state is a convenience hint. Icons MUST NOT use it for security decisions
and MUST NOT depend on message ordering beyond "latest value wins".

## 4. HTML icon contract

- RECOMMENDED: a complete document (`<!doctype html>`, `<html>`, `<head>`,
  `<body>`). Fragments are accepted but have no standard document shell.
- All CSS and JS MUST be inline (or `data:` / `blob:` URLs created at
  runtime). There is no bundler, no module loader, and no network access.
  CDN scripts, remote fonts, `fetch` / XHR and ES-module imports are blocked
  by the CSP or by the opaque origin.
- The host injects, before author markup: a CSP meta tag, the transparent
  reset, a `<base>` for the icon directory and the state bridge script. Do
  not add a CSP that forbids inline scripts if the icon uses scripts.
- Page navigation, forms, `alert` / `confirm` / `prompt`, popups and download
  prompts are blocked by the sandbox. Do not rely on `window.parent` (only
  `postMessage` is available) or on cookies / localStorage (opaque origin).
- `document.title` and page-level keyboard shortcuts are ignored.
- Uncaught runtime errors and unhandled rejections are reported to the host
  and cause fallback to the builtin icon. The icon MUST NOT throw during
  initial render.
- **WKWebView compatibility**: do not derive a scale factor from CSS trig
  functions (`transform: scale(tan(atan2(100cqw, 150px)))` evaluates to wrong
  values inside a WKWebView iframe — the icon can be clipped, blank or
  oversized at some sizes, even though Chrome renders it correctly). Use
  relative layout, or measure with `ResizeObserver` and set
  `element.style.transform = 'scale(' + width / designWidth + ')'`. The
  builtin `pet-icon.html` uses the latter.

## 5. React component icon contract

- One `.tsx` / `.jsx` file. It MUST default-export a React component
  (function or class; `React.memo` / `forwardRef` objects are accepted).
  Named exports are tolerated only when there is exactly one exported
  function and no default export.
- Props are exactly `{ state, size }` as described in §3. No other props or
  context from the host are provided.
- Allowed imports: `react`, `react-dom`, `react-dom/client`. Any other
  `require` path throws at runtime and triggers the builtin fallback.
  CSS imports, JSON imports and relative imports are NOT available.
- Style with inline `style` objects or an embedded `<style>` element. Images
  SHOULD use `data:` URLs (or runtime `blob:` URLs).
- Hooks are supported. Do not create portals into the parent, do not touch
  `window.parent` (except `postMessage`), and do not register global timers
  that leak after unmount.
- Compiled by Sucrase (TypeScript types erased, JSX → `React.createElement`,
  ESM `import`/`export` → local `require`/`exports`). There is no type check
  and no bundling at runtime. Use syntax Sucrase supports.
- Runtime errors (compile, render, effect) are reported to the host and
  fall back to the builtin icon.

## 6. Host enforcement / security boundary

The host enforces all of the following; icons MUST NOT attempt to bypass it:

- iframe `sandbox="allow-scripts"` only (no same-origin, no top navigation,
  no forms / popups / modals / downloads).
- Injected CSP: `default-src 'none'`; inline scripts/styles only plus the
  local `asset:` protocol; images/fonts/media from `data:`, `blob:` or the
  local asset protocol; `connect-src 'none'`.
- iframe `pointer-events: none`; host owns all pointer / context-menu input.
- Asset content is read via the Tauri asset protocol and injected as
  `srcDoc`; there is no direct host DOM access.
- Upload size cap 10 MB.
- Any load / compile / runtime failure resets the store to the builtin icon.

An icon is untrusted graphical content. It gets no Tauri API access, no
filesystem access and no authority over the host.

## 7. Minimal templates

HTML:

```html
<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  html, body { margin: 0; width: 100%; height: 100%; background: transparent; overflow: hidden; }
  .pet { width: 100%; height: 100%; display: grid; place-items: center; }
  .face { width: 74%; aspect-ratio: 1; border-radius: 26%; background: #0c3533;
          border: 3px solid #d44e63; transition: transform .15s ease; }
  html[data-pet-state="hover"] .face { transform: scale(1.06); }
  @media (prefers-reduced-motion: reduce) { .face { transition: none; } }
</style>
</head>
<body>
  <div class="pet"><div class="face"></div></div>
</body>
</html>
```

React component:

```tsx
type PetProps = { state: 'idle' | 'hover' | 'drag' | 'click'; size: number };

export default function Pet({ state, size }: PetProps) {
  const scale = state === 'hover' ? 1.06 : state === 'drag' ? 0.96 : 1;
  return (
    <svg
      viewBox="0 0 100 100"
      style={{ width: '100%', height: '100%', transform: `scale(${scale})`, transition: 'transform .15s ease' }}
      aria-label={`Pet ${state}, ${size}px`}
    >
      <rect x="18" y="30" width="64" height="40" rx="16" fill="#0c3533" stroke="#d44e63" strokeWidth="4" />
      <circle cx="40" cy="50" r="5" fill="#fff" />
      <circle cx="60" cy="50" r="5" fill="#fff" />
    </svg>
  );
}
```

## 8. Versioning

This document is **v1**. The message identifiers
(`folyn-pet-icon:state`, `folyn-pet-icon`), the `data-pet-state` attribute,
`--pet-size` and `window.__folynPetIcon` are the public contract. A breaking
change MUST bump the version in this document and update both the renderer
and the standard together.
