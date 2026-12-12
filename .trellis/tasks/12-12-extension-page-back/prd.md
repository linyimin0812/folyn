# Return from the editor to an extension page

When an extension page opens a document or an in-app browser tab, the shell Back action should return to the originating extension page. Keep the destination tab open. Reuse the toolbar, keyboard shortcuts and mouse side buttons. Follow document and anchor history in order. Scope the destination to the actual tab and vault. Avoid capturing background opens, failed loads, manual page changes or system-browser links. Remove invalid destinations when tabs close or extensions deactivate. Use the existing extension page lifecycle.

Verify with targeted history, extension API, toolbar and link tests. Leave changes uncommitted.

## Follow-up — tab strip
Move Back and Forward together to the fixed left edge of the tab bar, outside the scrolling tab list. Keep extension labels, shortcuts, inactive states and the right-side tab switcher.
