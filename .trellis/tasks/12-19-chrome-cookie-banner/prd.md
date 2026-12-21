# Chrome cookie import prompt

## Goal
Match the supplied two-line Chrome prompt directly below the web viewer toolbar. The existing desktop import supports cookies on macOS only.

## Requirements and acceptance
- Use the bundled Chrome mark, localized title and description, a rounded Import button and accessible dismiss button.
- Creating a webview, dismissing the prompt and reopening it must never start an import. Remove the automatic startup path. Keep the explicit command contract unchanged.
- Remember dismissal or success across tabs and offer a toolbar entry to reopen the prompt. Prevent duplicate requests while pending. On failure leave the prompt available for retry.
- Keep native content aligned below the prompt by reserving layout space. Show no prompt on unsupported platforms.
- Verify with focused mocked desktop tests and locale parity. No real browser data access, full builds, password support or toolbar redesign.
