# Show launched external applications in pet panel recents

Include applications opened from Folyn in the pet panel’s existing recent row. Users should be able to reopen them alongside recent extensions.

## Acceptance
- Successful pet search launches and switches (click or Enter) add an application to the same persisted move-to-front list as extensions. Deduplicate by path and respect the seven visible slots.
- Resolve name and icon from the native catalog, including after a restart. Skip missing applications. Keep native catalog checks in place.
- Reopen from a tile by mouse or keyboard, updating order only on success. Report failures without closing the panel.
- Keep pinning extension-only. Update the empty hint in all locales. Verify with focused tests.
