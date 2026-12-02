/** Validate native paths before handing them to the same import used by file dialogs. */
export function validateDrop(paths: string[], multiple: boolean, extensions: readonly string[] | null): string | null {
  if (!multiple && paths.length !== 1) return 'Trascina un solo file alla volta.';
  if (extensions && paths.some(path => !extensions.includes(path.split('.').pop()?.toLowerCase() ?? ''))) {
    return 'Formato file non supportato.';
  }
  return null;
}
