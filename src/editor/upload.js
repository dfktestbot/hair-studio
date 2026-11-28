export async function readImage(file, maxSize = 2048) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, maxSize / Math.max(bmp.width, bmp.height));
  if (scale === 1) return bmp;

  const out = await createImageBitmap(bmp, {
    resizeWidth: Math.round(bmp.width * scale),
    resizeHeight: Math.round(bmp.height * scale),
    resizeQuality: 'high',
  });
  bmp.close();
  return out;
}