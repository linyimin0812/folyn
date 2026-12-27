import { useCallback, useContext, useEffect, useState, createElement, Fragment } from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import { resolveAbsolutePath } from '@/services/externalFileProvider';
import { ExcalidrawPreview } from '../excalidraw/ExcalidrawPreview';
import { ResizableMedia } from './ResizableMedia';
import { AssetResolverContext } from './assetResolver';
import { ImageLightbox } from './ImageLightbox';

interface ImageDimensions {
  width: number;
  height: number;
}

// Session caches keyed by the document reference. The windowed preview
// unmounts and re-mounts chunks while the reader scrolls; without these the
// resolved URL and intrinsic size are discovered again on every re-mount,
// so the image collapses and then pops back into the layout (the reported
// image-scroll flicker).
const resolvedImageSrcCache = new Map<string, string>();
const imageDimensionsCache = new Map<string, ImageDimensions>();

function imageCacheKey(
  filePath: string,
  assetBase: string,
  src: string | undefined,
  hasResolver: boolean,
): string {
  return `${filePath}\u0000${assetBase}\u0000${hasResolver ? 'resolved' : 'local'}\u0000${src ?? ''}`;
}

/**
 * Resolve every local reference that needs no IPC synchronously. Returning
 * null means the async path (home expansion, `./`/`../` joins, resolver)
 * must run in the effect. Doing this in the state initializer avoids the
 * one-render flash of the raw (invalid in Tauri) src on each chunk re-mount.
 */
function resolveImageSrcSync(
  src: string | undefined,
  assetBase: string,
  remote: boolean,
  hasResolver: boolean,
): string | null {
  if (!src) return src ?? '';
  if (src.startsWith('http') || src.startsWith('data:')) return src;
  if (remote && hasResolver) return null;
  const imagePath = decodeURIComponent(src.replace(/^\.\//, ''));
  if (imagePath.startsWith('~/') || imagePath.startsWith('$HOME/')) return null;
  if (/^(\/|[A-Za-z]:[\\/])/.test(imagePath)) return convertFileSrc(imagePath);
  const hasRelSegments = /(?:^|\/|\\)\.\.?(?:\/|\\|$)/.test(imagePath);
  if (assetBase) {
    if (hasRelSegments) return null;
    return convertFileSrc(`${assetBase}/${imagePath}`);
  }
  return src;
}

/**
 * Async img renderer: resolves `~/` and `$HOME/`-prefixed paths via Tauri
 * path APIs (homeDir is async), then converts to an asset:// URL via
 * `convertFileSrc`. Absolute paths (`/…`, `C:\…`) pass straight to
 * `convertFileSrc`. Vault-relative and `./` `../` paths join against
 * `assetBase` (the document's directory). Excalidraw paths route through
 * ExcalidrawPreview. Wrapped in ResizableMedia when a source line is
 * attached (for drag-resize writeback). Under an {@link AssetResolverContext}
 * (a document that is not on disk) every local reference goes to the resolver.
 * Clicking a rendered image (not Excalidraw) opens it full-size in
 * {@link ImageLightbox} — the 720px column downscales detailed SVGs to blur.
 */
export function VaultImageInner(props: {
  src?: string;
  alt?: string;
  rest: Record<string, any>;
  sourceLine?: number;
  filePath: string;
  assetBase: string;
  imageLoading?: 'lazy' | 'eager';
  contentRef: React.MutableRefObject<string>;
  onChangeRef: React.MutableRefObject<((content: string) => void) | undefined>;
}): React.ReactElement {
  const { src, alt, rest, sourceLine, filePath, assetBase, imageLoading = 'lazy', contentRef, onChangeRef } = props;
  const resolveAsset = useContext(AssetResolverContext);
  const remote = !!resolveAsset && !!src && !src.startsWith('http') && !src.startsWith('data:');
  const cacheKey = imageCacheKey(filePath, assetBase, src, !!resolveAsset);
  const dimensions = imageDimensionsCache.get(cacheKey);
  const [resolvedSrc, setResolvedSrc] = useState<string | null>(() => {
    const cached = resolvedImageSrcCache.get(cacheKey);
    if (cached !== undefined) return cached;
    return resolveImageSrcSync(src, assetBase, remote, !!resolveAsset);
  });
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const closeLightbox = useCallback(() => setLightboxSrc(null), []);

  // ponytail: resolve ~ / $HOME / absolute / vault-relative paths. Synchronous
  // for http/data/absolute; async for ~/ and $HOME/ (homeDir() IPC) AND for
  // relative paths with ../ segments (join+normalize IPC to resolve them).
  // The effect re-runs when src or assetBase changes.
  useEffect(() => {
    if (!src) {
      setResolvedSrc('');
      return;
    }
    let cancelled = false;
    const cached = resolvedImageSrcCache.get(cacheKey);
    if (cached !== undefined) {
      setResolvedSrc(cached);
      return () => { cancelled = true; };
    }
    const sync = resolveImageSrcSync(src, assetBase, remote, !!resolveAsset);
    if (sync !== null) {
      resolvedImageSrcCache.set(cacheKey, sync);
      setResolvedSrc(sync);
      return () => { cancelled = true; };
    }
    if (remote && resolveAsset) {
      setResolvedSrc(null);
      resolveAsset(src)
        .then((url) => {
          if (cancelled) return;
          const value = url ?? '';
          resolvedImageSrcCache.set(cacheKey, value);
          setResolvedSrc(value);
        })
        .catch(() => { if (!cancelled) setResolvedSrc(''); });
      return () => { cancelled = true; };
    }
    const rawPath = src.replace(/^\.\//, '');
    const imagePath = decodeURIComponent(rawPath);
    const hasRelSegments = /(?:^|\/|\\)\.\.?(?:\/|\\|$)/.test(imagePath);
    const isHomeRel = imagePath.startsWith('~/') || imagePath.startsWith('$HOME/');

    if (isHomeRel) {
      resolveAbsolutePath(imagePath).then((abs) => {
        if (cancelled) return;
        const url = convertFileSrc(abs);
        resolvedImageSrcCache.set(cacheKey, url);
        setResolvedSrc(url);
      }).catch(() => {
        if (!cancelled) setResolvedSrc(src);
      });
    } else if (assetBase && hasRelSegments) {
      // ../ and ./ segments must be normalized — convertFileSrc can't
      // resolve them from the asset:// URL alone.
      import('@tauri-apps/api/path').then(({ join, normalize }) =>
        join(assetBase, imagePath).then((joined) => normalize(joined)),
      ).then((abs) => {
        if (cancelled) return;
        const url = convertFileSrc(abs);
        resolvedImageSrcCache.set(cacheKey, url);
        setResolvedSrc(url);
      }).catch(() => {
        if (cancelled) return;
        const url = convertFileSrc(`${assetBase}/${imagePath}`);
        resolvedImageSrcCache.set(cacheKey, url);
        setResolvedSrc(url);
      });
    } else {
      // Unreachable for local paths (resolveImageSrcSync handled them), but
      // keeps the fallback behavior if a new shape slips through.
      setResolvedSrc(src);
    }
    return () => { cancelled = true; };
  }, [src, assetBase, remote, resolveAsset, cacheKey]);

  // Compose with whatever react-markdown passed in rest (className/onClick).
  const zoomable = {
    className: `${rest.className ?? ''} cursor-zoom-in`.trim(),
    onClick: (e: React.MouseEvent<HTMLImageElement>) => {
      rest.onClick?.(e);
      if (e.defaultPrevented) return;
      // A linked image follows its link; a drag-selection ending here keeps its selection.
      if (e.currentTarget.closest('a')) return;
      if (window.getSelection()?.isCollapsed === false) return;
      const url = e.currentTarget.currentSrc || e.currentTarget.src;
      if (url) setLightboxSrc(url);
    },
  };
  const withLightbox = (el: React.ReactElement): React.ReactElement => {
    const wrapped = sourceLine == null ? el : createElement(ResizableMedia, {
      kind: 'img', sourceLine, contentRef, onChangeRef,
      intrinsicWidth: dimensions?.width,
    }, el);
    // Always a Fragment so opening the lightbox doesn't change the root type and remount the img.
    return createElement(Fragment, null, wrapped,
      lightboxSrc ? createElement(ImageLightbox, { src: lightboxSrc, alt: alt ?? '', onClose: closeLightbox }) : null);
  };
  const rememberDimensions = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget;
    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
      imageDimensionsCache.set(cacheKey, { width: img.naturalWidth, height: img.naturalHeight });
    }
    rest.onLoad?.(e);
  };
  // width/height attributes give the browser the intrinsic aspect ratio so
  // CSS height:auto reserves the image box before the bytes arrive. Let an
  // explicit raw-HTML size win.
  const sizeAttrs = dimensions && rest.width == null && rest.height == null
    ? { width: dimensions.width, height: dimensions.height, 'data-intrinsic-size': '' }
    : null;

  if (!src || src.startsWith('http') || src.startsWith('data:')) {
    return withLightbox(createElement('img', {
      src, alt, ...sizeAttrs, ...rest, onLoad: rememberDimensions, ...zoomable,
    }));
  }

  const rawPath = src.replace(/^\.\//, '');
  const imagePath = decodeURIComponent(rawPath);
  const isHomeRel = imagePath.startsWith('~/') || imagePath.startsWith('$HOME/');
  const isAbs = /^(\/|[A-Za-z]:[\\/])/.test(imagePath);
  const isExternal = isHomeRel || isAbs;

  if (imagePath.endsWith('.excalidraw') && !remote) {
    const fileDir = filePath ? filePath.substring(0, Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))) : '';
    const vaultPath = isExternal ? imagePath : (fileDir ? `${fileDir}/${imagePath}` : imagePath);
    const imgEl = createElement(ExcalidrawPreview, { filePath: vaultPath, alt });
    if (sourceLine == null) return imgEl;
    return createElement(ResizableMedia, { kind: 'img', sourceLine, contentRef, onChangeRef }, imgEl);
  }

  return withLightbox(createElement('img', {
    // A remote reference is not a loadable URL; show nothing until resolved.
    src: resolvedSrc ?? (remote ? undefined : src),
    alt,
    loading: imageLoading,
    ...sizeAttrs,
    ...rest,
    onLoad: rememberDimensions,
    ...zoomable,
  }));
}
