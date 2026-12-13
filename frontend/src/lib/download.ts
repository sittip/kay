// File: frontend/src/lib/download.ts
// Saves a Blob as a file (exports, templates).
export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** filename="..." from a Content-Disposition header. */
export function fileNameFrom(contentDisposition: string | null, fallback: string): string {
  const match = contentDisposition && /filename="([^"]+)"/.exec(contentDisposition);
  return match ? match[1] : fallback;
}

