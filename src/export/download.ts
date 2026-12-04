export function downloadFile(blob: Blob, name: string, extension: string) {
  const filename = name
    .replace(/[^\p{L}\p{N} _-]/gu, '_')
    .slice(0, 80) || 'project';

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');

  link.href = url;
  link.download = `${filename}.${extension}`;
  link.click();

  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
