import React from 'react';
import { ThemeIcon, hasIcon } from './ThemeIcon';
import { getHandlerByExtension, getHandlerById } from '@/components/file-types/registry';
import { isBinaryExtension } from '@/components/file-types/binaryExtensions';
import { isDeclaredByInstalledExtension } from '@/components/file-types/declaredByExtension';

interface FileIconProps {
  filename: string;
  isDir?: boolean;
  /** File-type id (e.g. 'web') to pick a type-specific icon. */
  fileType?: string;
  webIcons?: string[];
  privatePage?: boolean;
}

const S = 16;

const EXT_TO_THEME_ICON: Record<string, string> = {
  md: 'markdown',
  markdown: 'markdown',
  mdx: 'markdown',
  html: 'xhtml',
  htm: 'xhtml',
  ts: 'typeScript',
  tsx: 'typeScript',
  mts: 'typeScript',
  js: 'javaScript',
  mjs: 'javaScript',
  jsx: 'jsx',
  json: 'json',
  css: 'cssClass',
  scss: 'cssClass',
  less: 'cssClass',
  py: 'python',
  pyw: 'python',
  yaml: 'yaml',
  yml: 'yaml',
  sql: 'sql',
  csv: 'spreadsheet',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  svg: 'svg',
  bmp: 'image',
  ico: 'image',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  fish: 'shell',
  txt: 'text',
  text: 'text',
  java: 'java',
  markmap: 'mindMap',
  drawio: 'drawio',
  dio: 'drawio',
  puml: 'plantuml',
  pu: 'plantuml',
  plantuml: 'plantuml',
  gv: 'graphviz',
  dot: 'graphviz',
  graphviz: 'graphviz',
  mmd: 'mermaid',
  mermaid: 'mermaid',
  conf: 'nginx',
};

const HANDLER_TO_THEME_ICON: Record<string, string> = {
  markdown: 'markdown',
  html: 'xhtml',
  image: 'image',
  csv: 'spreadsheet',
  json: 'json',
  markmap: 'mindMap',
  drawio: 'drawio',
  plantuml: 'plantuml',
  graphviz: 'graphviz',
  mermaid: 'mermaid',
  code: 'javaScript',
  svg: 'svg',
};

function ExcalidrawIcon() {
  return (
    <svg width={S} height={S} viewBox="0 0 16 16" fill="none" style={{ stroke: 'var(--ic-draw)' }} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M11.5 2.5l2 2-8.5 8.5-3 .5.5-3z" />
      <path d="M9.5 4.5l2 2" />
    </svg>
  );
}

function WebIcon() {
  return (
    <svg width={S} height={S} viewBox="0 0 16 16" fill="none" style={{ stroke: 'var(--ic-web)' }} strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="8" cy="8" r="5.5" />
      <ellipse cx="8" cy="8" rx="2.5" ry="5.5" />
      <path d="M2.5 8h11" />
      <path d="M3.2 5.2h9.6" />
      <path d="M3.2 10.8h9.6" />
    </svg>
  );
}

function PageIcon({ icons, privatePage }: { icons: string[]; privatePage?: boolean }) {
  const [index, setIndex] = React.useState(0);
  const src = icons[index];
  if (!src) return <WebIcon />;
  return (
    <img key={src} src={src} alt="" draggable={false} width={S} height={S}
      referrerPolicy="no-referrer" crossOrigin={privatePage ? 'anonymous' : undefined}
      className="size-4 shrink-0 object-contain" onError={() => setIndex(index + 1)} />
  );
}

export function FileIcon({ filename, isDir, fileType, webIcons, privatePage }: FileIconProps) {
  if (isDir) {
    return <ThemeIcon name="folder" />;
  }

  if (fileType === 'web') {
    return webIcons?.length
      ? <PageIcon key={webIcons.join('\n')} icons={webIcons} privatePage={privatePage} />
      : <WebIcon />;
  }

  const ext = filename.split('.').pop()?.toLowerCase() ?? '';

  if (ext === 'excalidraw') return <ExcalidrawIcon />;

  const iconName = EXT_TO_THEME_ICON[ext];
  if (iconName && hasIcon(iconName)) return <ThemeIcon name={iconName} />;

  // ponytail: no built-in ext mapping — consult the registry lazily (render
  // time, AFTER the registry's eager `import.meta.glob` has resolved, so no
  // TDZ). A extension handler may supply its own `icon` (ReactNode), so extension
  // file types get their icon without modifying host source.
  //
  // NOTE: only the <FileIcon> component does this. The legacy `getFileTypeIcon`
  // function below is called at module load by built-in handler index.ts
  // files (before registry is initialized), so it must NOT touch the
  // registry — that would re-introduce the cycle.
  const handler = fileType ? getHandlerById(fileType) : getHandlerByExtension(ext);
  // Skip the generic code handler's icon (javaScript) for files that are only
  // recognized as a fallback — use the neutral documentation icon instead.
  if (handler && handler.id !== 'code' && handler?.icon) return <>{handler.icon}</>;

  // No provider claims this extension. A known binary format OR a format an
  // inactive extension declares → the `unknown` icon (it opens as an
  // unsupported view); an unmapped text-ish ext → the neutral documentation
  // icon (it opens in the text editor).
  return <ThemeIcon name={(isBinaryExtension(ext) || isDeclaredByInstalledExtension(ext)) ? 'unknown' : 'documentation'} />;
}

export function getFileTypeIcon(handlerId: string): React.ReactElement {
  if (handlerId === 'excalidraw') return <ExcalidrawIcon />;
  if (handlerId === 'web') return <WebIcon />;

  const iconName = HANDLER_TO_THEME_ICON[handlerId];
  if (iconName && hasIcon(iconName)) return <ThemeIcon name={iconName} />;

  return <ThemeIcon name="documentation" />;
}
