import type { ViewMode } from '@/components/file-types/types';
import { useEditorPrefsStore } from '@/store/editorPrefsStore';

/** Mode a freshly created / example Markdown document opens in. It is about to
 *  be written, so prefer live editing, then split, then plain source editing
 *  when the user has turned both optional modes off. */
export function preferredMarkdownWriteMode(): ViewMode {
  const { enableMarkdownLiveMode, enableMarkdownSplitMode } = useEditorPrefsStore.getState();
  if (enableMarkdownLiveMode) return 'live';
  if (enableMarkdownSplitMode) return 'split';
  return 'edit';
}
