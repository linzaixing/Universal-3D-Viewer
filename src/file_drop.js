/** Expand browser directory drops, retaining relative paths for model dependencies. */
export async function collectDroppedFiles(dataTransfer) {
  // Capture entries while the drop event still owns its DataTransfer store.
  const files = [...(dataTransfer?.files || [])];
  const entries = [...(dataTransfer?.items || [])]
    .filter(item => item.kind === 'file')
    .map(item => item.webkitGetAsEntry?.() || null)
    .filter(Boolean);
  if (!entries.length) return files;

  const collected = [];
  async function visit(entry, parentPath = '') {
    const path = `${parentPath}${entry.name}`;
    if (entry.isFile) {
      const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
      // Native File objects from entry.file() normally omit webkitRelativePath.
      Object.defineProperty(file, 'webkitRelativePath', { value: path, configurable: true });
      collected.push(file);
      return;
    }
    if (!entry.isDirectory) return;
    const reader = entry.createReader();
    // readEntries() returns batches, not necessarily every directory entry at once.
    while (true) {
      const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
      if (!batch.length) break;
      for (const child of batch) await visit(child, `${path}/`);
    }
  }
  for (const entry of entries) await visit(entry);
  return collected;
}
