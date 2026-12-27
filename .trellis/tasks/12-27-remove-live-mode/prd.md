# Remove Markdown Live editing

Remove the Markdown Live editor, registration, UI, commands, preferences,
styles, translations, exclusive helpers and tests. Preserve reading, source
editing, optional split, preview zoom and presentation. Existing documents
open in preview by default. Newly created and example documents open in
split when enabled and source editing otherwise.

## Acceptance criteria

- [x] Remove Live mode extensions, helpers, UI and commands.
- [x] Remove preference defaults, setters, persistence and hydration.
- [x] Remove Live translations in all six locales.
- [x] Preserve split heading navigation, reading zoom and presentation.
- [x] Update affected tests and active editor specifications.
- [x] Preserve pre-existing Agent management work.
- [x] Run targeted tests and syntax validation without a full build.

## Verification

Twenty desktop test files passed with 234 tests. Changed TypeScript files
were parsed for syntax errors. Both modified CSS files and all 18 modified
translation files parsed successfully. Git diff whitespace checks passed.
Searches found no remaining Live mode symbols in application code, tests,
packages, extensions or active specifications.

## Review state

Implementation and verification are complete. No full build or whole-project
typecheck was run. Committed as 540bc431 after user approval and a local sensitive information review. The audited diff and resulting file contents had no unresolved company intranet or credential findings. No push was performed.
