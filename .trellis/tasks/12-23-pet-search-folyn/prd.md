# Open Folyn from pet search

The user wants to search for folyn in the desktop pet and open the Folyn host window. Use the standard application result interactions and bring the existing main window forward.

## Acceptance criteria

- In ordinary search, a case-insensitive Folyn prefix including the full name shows a built-in Folyn application row immediately, even before installed apps load.
- Clicking it or pressing Enter on it emits the existing show-main action and dismisses the panel. Preserve the current main-window page and omit external app launches and recent app paths.
- Keep extension browsing and path search unchanged. Keep the selected result stable when the installed app list arrives.
- Verify with targeted panel and host router tests. No whole-project compile.

## Technical notes

The native pet_apps catalog excludes Folyn by design. Keep that exclusion and use the pet menu event to reach petHostRouter. Use the shipped Folyn logo.

## Verification

The three new cases failed before implementation because the panel had no Folyn option. After implementation, all 154 cases across PetPanelApp, PetPathSearchResults, petHostRouter, usePetHostBridge and petPanelRecents passed. Window operations are mocked in these tests. No native build was run.
