# Embedded HTTPS load errors

The reported LAN page returns a self-signed certificate on a local HTTPS HEAD request. The viewer shows only a generic error. Keep system certificate validation, report the WebKit error on first navigation and retain it through any in-flight timeout probe. Expose meaningful startup errors and let the user retry after correcting the problem. Verify with mocked browser events, no real cookies, no project build.

## Verification
- A credential-free HTTPS HEAD failed certificate verification with curl code 60 (self-signed certificate).
- A standalone ephemeral WKWebView on macOS returned no callback when adding failure selectors after delegate assignment. Reassigning the delegate reported NSURLErrorDomain -1202 on the same URL. The probe used HEAD and disabled JavaScript and cookies.
- Both new regression cases produced the reported unknown-error text before the fix. The four targeted Vitest suites now pass (26 tests). Rust syntax was parsed with rustfmt, with no desktop build.
