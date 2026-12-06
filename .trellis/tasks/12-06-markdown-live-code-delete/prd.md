# Remove a fenced code block in Markdown live editing

Removing a rendered fenced code block currently requires opening its source and selecting both fences and the body. Provide a local Delete code block action beside Edit source on a rendered code block.

- Delete the block's complete source lines in one undoable editor transaction.
- Keep surrounding content editable and place the caret at the deletion point.
- Use the currently mounted source range. Apply the action only when the document still contains the block at that range and the editor can safely edit it.
- Verify the action with neighboring text, a block at the end of a document, and undo. Check editing and deletion on the line below in WebKit.

In live editing, the first Command+A or Ctrl+A inside a focused fenced code block selects that block's source, including both fences. Clicking the rendered code activates this shortcut without opening its source until selection. The shortcut retains document-wide selection when used again or when used outside a code block. Source mode retains document-wide selection.
