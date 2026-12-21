# 恢复 Markdown 分屏模式与左侧扩展拖动排序

## Goal

1. Restore Markdown's original split view (`edit` + `preview`) alongside the
   live editing mode.
2. Let the user turn the Markdown live editing and split modes on/off in
   Settings → Editor, persisted with the editor preferences.
3. Let left Activity Bar extension entries (extension pages, extension panels,
   built-in activity/translation entries) be reordered by dragging and persist
   the order across restarts.

## Requirements

- Markdown provider declares `edit`, `live`, `split`, `preview` in that order;
  `defaultMode` stays `preview`.
- Settings → Editor gets two toggles: enable live editing mode, enable split
  mode. Both default to on. Disabled modes disappear from the top bar, command
  palette, cycle shortcut, and cannot be restored/activated; active tabs fall
  back to the handler default.
- New Markdown creation/example picks live when enabled, otherwise split when
  enabled, otherwise the handler default.
- The Activity Bar entries between the fixed Files button and the fixed
  bottom Git/Settings group are drag-reorderable with a 5px click threshold.
  The resulting id order is persisted in the appearance settings slice and
  applied on next launch; newly added entries without a saved position keep
  their default relative order after positioned entries.
- Fixed Files, Git and Settings buttons do not participate.

## Out of Scope

- Changing non-Markdown providers' modes.
- Per-file or per-vault activity bar orders.
- Reordering items inside a sidebar panel.

## Verification

- Targeted vitest suites for editor prefs, ActivityBar, Topbar, editor open
  mode, and mode-dependent helpers.
- No whole-project builds per AGENTS.md.
