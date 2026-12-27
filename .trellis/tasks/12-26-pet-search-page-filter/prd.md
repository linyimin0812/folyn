# Prioritize launchable extensions in pet search

The pet launcher should only list extensions that can open a UI. Use the existing extension row openMode for installed extensions. An enabled collector can supply a name and an icon without exposing a page or popup.

## Acceptance criteria

- Exclude installed extensions without an open destination in text search, slash search and the all-extensions list before limiting results.
- Retain enabled main pages, popup tools and dual destinations. Preserve built-in appearance gates and disabled-extension filtering.
- Show matching extensions first, followed by applications, commands, vault files and external files. Keep keyboard activation in display order and preserve selection when apps arrive.
- Cover filtering and ordering in the desktop pet panel tests. Leave settings, pins and recents unchanged.
