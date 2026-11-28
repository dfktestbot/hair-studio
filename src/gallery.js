export async function listDesigns() {
  const r = await fetch('/api/designs');
  if (!r.ok) throw new Error('Could not load gallery');
  const data = await r.json();
  return data.designs || [];
}

export async function saveDesign({ name, params, imageBlob, thumbBlob, code }) {
  const fd = new FormData();
  fd.append('name', name);
  fd.append('code', code);
  fd.append('params', JSON.stringify(params));
  fd.append('image', imageBlob, 'image');
  fd.append('thumb', thumbBlob, 'thumb.jpg');

  const r = await fetch('/api/designs', { method: 'POST', body: fd });
  if (!r.ok) {
    const body = await r.json().catch(() => ({}));
    const err = new Error(body.error || 'Save failed');
    err.status = r.status;
    throw err;
  }
  return (await r.json()).design;
}

// Shrink the source image so it stays well under the 4.5 MB request limit
export function bitmapToBlob(bmp, max = 1024) {
  const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * s);
  c.height = Math.round(bmp.height * s);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((res) => c.toBlob(res, 'image/webp', 0.85));
}