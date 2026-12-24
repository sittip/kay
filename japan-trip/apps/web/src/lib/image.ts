/** Phone photos are often above the upload limit; a receipt stays readable at 2200 px. */
export async function fitUpload(file: File, max = 4 * 1024 * 1024): Promise<File> {
  if (!file.type.startsWith('image/') || file.size <= max) return file;
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 2200 / Math.max(bitmap.width, bitmap.height));
  const canvas = Object.assign(document.createElement('canvas'), { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) });
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
  return blob ? new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' }) : file;
}
export const asForm = (file: File) => {
  const form = new FormData();
  form.append('file', file);
  return form;
};
