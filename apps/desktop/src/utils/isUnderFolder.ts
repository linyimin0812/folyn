/**
 * Path-containment predicate for external folders — is a file path inside a
 * registered external-folder root?
 *
 * Used to dedupe MRU external-file rows that a pinned folder's tree already
 * reaches (ExternalSection hides such rows; the pet-panel search's external
 * group filters them out the same way). Extracted from ExternalSection.tsx
 * so both surfaces apply ONE rule — a drift here would make the Files panel
 * and the pet search disagree about which rows exist.
 */

/** True when `p` is `folderPath` itself or nested under it. Separator-
 *  agnostic — a Windows-typed file path must still match a `/`-separated
 *  folder root and vice versa. */
export function isUnderFolder(p: string, folderPath: string): boolean {
  return (
    p === folderPath ||
    p.startsWith(folderPath + '/') ||
    p.startsWith(folderPath + '\\')
  );
}
