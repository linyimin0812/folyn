# Desktop pet icon: HTML and React component formats

## Goal

A desktop pet icon can be a vector, animated document instead of only a
bitmap. Users can upload a self-contained `.html` page or a single-file
`.tsx` / `.jsx` React component alongside the existing image formats, and the
icon stays sharp at every pet size.

## Requirements

- Add `.html`, `.htm`, `.tsx`, `.jsx` to the icon picker's accepted formats.
  Existing png / jpg / jpeg / webp / svg / gif icons keep working unchanged.
- Render HTML icons and React component icons in a sandboxed iframe (no
  same-origin access, no top navigation, no forms/popups). Scripts are allowed
  so CSS/JS animation works.
- The icon document is transparent by default and fills the mascot box. The
  pet's own click / drag / hover handling must keep working over the icon:
  the iframe is pointer-events:none and the parent sprite layer owns input.
- React component icons are TSX/JSX source files that default-export a React
  component. They are compiled in the renderer with Sucrase and run against a
  production React UMD build inside the sandbox. Imports are limited to
  `react` / `react-dom`; inline styles are expected (no bundler).
- A single icon render path is shared by the pet window and the settings
  preview / icon library thumbnails.
- A broken / missing / failing icon falls back to the builtin GIF, same as
  broken images today. Failing documents report back to the host via
  postMessage so the fallback still happens.
- Icon documents are restricted by an injected CSP: no network access
  (connect-src none), only inline/asset scripts and styles, and local/data
  images, fonts and media.
- Update the settings hint and unsupported-format error in all six locales
  (zh / en / ja / es / de / fr).

## Decisions

- The format is derived from the file extension, so the persisted icon
  schema (`petIconPath` / `petIcons`) does not change.
- The HTML source is read through the Tauri asset protocol (the pet window
  does not have fs scope for `~/.folyn/pet-icon`), then injected as `srcDoc`
  with a `<base>` pointing at the icon's directory so sibling assets resolve.
- TSX compilation happens in the host window via a lazily imported Sucrase
  chunk; React UMD sources are vendored under
  `apps/desktop/src/assets/vendor/` and inlined into the iframe document.
- A custom icon that fails is reset to builtin (existing behaviour).

## Out of scope

- Bundle-resolution of imports, npm dependencies, CSS modules, or a build
  step for uploaded component files.
- Per-icon design-size configuration / auto-fitting arbitrary layouts.
- User-provided HTML loaded with Tauri IPC access.

## Acceptance

- Uploading the linked `pet.html` (150×80 animated robot) shows the animated
  robot as the pet, crisp at every pet size, and clicking / dragging the pet
  still works.
- Uploading a `.tsx` file such as
  `export default function Pet() { return <div style={{ fontSize: 40 }}>🐶</div> }`
  renders that component.
- Existing image icons behave exactly as before.
- Unit tests cover extension detection, document building / escaping, and the
  mascot rendering an iframe for HTML icons.

## Standard

- Authoring and runtime contract: `.trellis/spec/desktop/frontend/pet-icon-format.md` (Pet Icon Format Standard v1).
- Host → icon state is standardized: `postMessage({ type: 'folyn-pet-icon:state', state, size })`, reflected as `data-pet-state` / `--pet-size` on `<html>`, and as `{ state, size }` props for React components.

## Follow-up: builtin default migration

- Make the supplied `pet.html` robot the builtin default icon, bundled as
  `apps/desktop/src/assets/pet-icon.html`.
- Delete the old `apps/desktop/src/assets/pet.gif` bitmap and all imports of it.
- Robust WKWebView sizing: the supplied HTML's
  `transform: scale(tan(atan2(100cqw, 150px)))` computes wrong scales in
  WKWebView (blank at 64x56/80x80, clipped at 150x150). Replace it with a
  `ResizeObserver`-driven inline scale.
- The settings preview and library thumbnails must render HTML icons at their
  actual box sizes (62x54 preview, 76x76 thumbnail content boxes).
- Patch the already-uploaded copy under `~/.folyn/pet-icon/` with the same
  scale fix so the existing custom selection renders after reload.
