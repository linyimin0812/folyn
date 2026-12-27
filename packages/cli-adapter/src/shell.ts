/** Shell-quote a single argument using single-quote wrapping. */
export function quoteShellArg(s: string): string {
  return `'${s.replace(/'/g, "'\\''")}'`;
}

/**
 * Compose the full shell command string: optionally `cd` into the working dir,
 * then `exec cli ... < /dev/null`. Each arg is shell-quoted so values
 * containing JSON / spaces survive intact.
 */
export function buildOneShotCommand(
  cliPath: string,
  workingDir: string,
  args: string[],
): string {
  const cliCmd = [cliPath, ...args].map(quoteShellArg).join(' ') + ' < /dev/null';
  return workingDir
    ? `cd ${quoteShellArg(workingDir)} && exec ${cliCmd}`
    : `exec ${cliCmd}`;
}

/** Split a stdout chunk into complete JSONL lines plus a trailing remainder.
 * Splits on `\n` ONLY — not a Unicode-aware reader. rpc.md warns that
 * generic readers (Node `readline`) also split on U+2028 / U+2029, which
 * are valid inside JSON strings; `split('\n')` does not. */
export function splitJsonlLines(prevBuffer: string, chunk: string): { lines: string[]; buffer: string } {
  const combined = prevBuffer + chunk;
  const parts = combined.split('\n');
  // Last element is the incomplete remainder (may be '').
  const buffer = parts.pop() ?? '';
  return { lines: parts, buffer };
}
