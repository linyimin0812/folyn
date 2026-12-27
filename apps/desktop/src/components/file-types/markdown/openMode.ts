import type { ViewMode } from '@/components/file-types/types';
import { useEditorPrefsStore } from '@/store/editorPrefsStore';

/** New and example documents open with the editor visible. */
export function preferredMarkdownWriteMode(): ViewMode {
  return useEditorPrefsStore.getState().enableMarkdownSplitMode ? 'split' : 'edit';
}
