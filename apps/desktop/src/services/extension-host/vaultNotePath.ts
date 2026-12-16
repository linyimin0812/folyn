/**
 * Pure path helpers for the sandbox `vault:create-note` RPC.
 *
 * The host is authoritative: the extension may validate/prepare the path it
 * sends, but the host re-checks that it is a vault-relative Markdown note path
 * and generates collision-free candidate names (`note.md`, `note 2.md`, …).
 */

/** Candidate attempts for `vault:create-note`: original + suffix 2…1000. */
export const MAX_NOTE_CREATE_ATTEMPTS = 1000;

/**
 * Validate a vault-relative `.md` path supplied by a sandbox extension.
 * Returns the path unchanged (forward slashes) or throws a human-readable error.
 */
export function validateVaultNotePath(path: string): string {
  if (path === '') throw new Error('Note path must not be empty');
  if (path.includes('\0')) throw new Error('Note path must not contain NUL characters');
  if (path.startsWith('/')) throw new Error('Note path must be relative to the selected vault');
  if (path.includes('\\')) throw new Error('Note path must use forward slashes');
  if (path.includes(':')) throw new Error('Note path must not contain a colon');
  const segments = path.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    throw new Error('Note path must not contain empty, "." or ".." segments');
  }
  if (!path.toLowerCase().endsWith('.md')) {
    throw new Error('Note path must end with .md');
  }
  return path;
}

/**
 * Candidate path for a collision attempt: 0 = the original path,
 * 1 = `<stem> 2.md`, 2 = `<stem> 3.md`, … (the `.md` extension is preserved
 * verbatim, so `.MD` stays `.MD`). `path` must already be validated by
 * `validateVaultNotePath`.
 */
export function nextNotePath(path: string, attempt: number): string {
  if (attempt <= 0) return path;
  const extension = path.slice(-3);
  const stem = path.slice(0, -3);
  return `${stem} ${attempt + 1}${extension}`;
}
