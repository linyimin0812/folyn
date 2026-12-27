import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { loadPetIconDocument } from './petIconDocumentBuilder';
import {
  createPetIconStateMessage,
  PET_ICON_ERROR_SOURCE,
  type PetIconState,
} from './petIconProtocol';

export interface PetIconFrameProps {
  /** Complete sandbox document (built by `petIconDocumentBuilder`). */
  doc: string;
  className?: string;
  style?: CSSProperties;
  /** Accessible name for the iframe. */
  title?: string;
  /** Host-owned interaction state forwarded to the icon document. */
  state?: PetIconState;
  /** Rendered icon box width in CSS px (becomes `--pet-size`). Defaults to
   *  the iframe's measured width. */
  size?: number;
  /** Called once when the document reports a runtime error. */
  onError?: () => void;
}

/** Sandboxed iframe for a ready icon document. The frame is
 *  pointer-events:none — the surrounding sprite layer owns click / drag /
 *  hover handling, so an icon document can never swallow the pet's input. */
export function PetIconFrame({
  doc,
  className,
  style,
  title,
  state = 'idle',
  size,
  onError,
}: PetIconFrameProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const failedRef = useRef(false);

  useEffect(() => {
    failedRef.current = false;
  }, [doc]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      const data = event.data as { source?: unknown; error?: unknown } | null;
      if (!data || data.source !== PET_ICON_ERROR_SOURCE || !data.error) return;
      if (failedRef.current) return;
      failedRef.current = true;
      console.warn('[pet] icon document reported an error:', data.error);
      onErrorRef.current?.();
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [doc]);

  const postState = useCallback(() => {
    const frame = iframeRef.current;
    const boxWidth = size ?? frame?.clientWidth;
    const nextSize = boxWidth && boxWidth > 0 ? boxWidth : undefined;
    frame?.contentWindow?.postMessage(createPetIconStateMessage(state, nextSize), '*');
  }, [state, size]);

  useEffect(() => {
    postState();
  }, [doc, postState]);

  return (
    <iframe
      ref={iframeRef}
      className={className}
      title={title ?? 'Pet icon'}
      sandbox="allow-scripts"
      srcDoc={doc}
      scrolling="no"
      onLoad={postState}
      style={{
        display: 'block',
        width: '100%',
        height: '100%',
        border: 0,
        background: 'transparent',
        pointerEvents: 'none',
        ...style,
      }}
    />
  );
}

export interface PetIconDocumentProps {
  path: string;
  kind: 'html' | 'component';
  className?: string;
  style?: CSSProperties;
  /** Accessible name for the iframe. */
  title?: string;
  /** Host-owned interaction state forwarded to the icon document. */
  state?: PetIconState;
  /** Rendered icon box width in CSS px (becomes `--pet-size`). */
  size?: number;
  /** Called once when the document cannot be loaded, compiled, or throws at
   *  runtime. The pet falls back to the builtin icon via this callback. */
  onError?: () => void;
}

/** Loads a custom `.html` / `.tsx` icon from disk and renders it in a
 *  sandboxed iframe (`PetIconFrame`). */
export function PetIconDocument({
  path,
  kind,
  ...frameProps
}: PetIconDocumentProps) {
  const [doc, setDoc] = useState<string | null>(null);
  const onErrorRef = useRef(frameProps.onError);
  onErrorRef.current = frameProps.onError;

  useEffect(() => {
    let cancelled = false;
    setDoc(null);
    void loadPetIconDocument(path, kind)
      .then((next) => {
        if (!cancelled) setDoc(next);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        console.warn('[pet] icon document failed to load, falling back:', path, error);
        onErrorRef.current?.();
      });
    return () => {
      cancelled = true;
    };
  }, [path, kind]);

  if (!doc) return null;

  return <PetIconFrame doc={doc} {...frameProps} />;
}
