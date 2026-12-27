# Fix VaultImage optional src narrowing

TypeScript reports TS18048 at the local path replacement in VaultImageInner. Guard the optional source in the effect so missing input cannot reach path resolution. Preserve the rendered src and existing cache behavior for valid images.

- [x] Path replacement operates on a string without a type assertion. The effect clears the resolved value and returns for missing or empty input.
- [x] Reviewed the affected code. All eight VaultImage tests and the targeted diff check passed. No project build was run.
