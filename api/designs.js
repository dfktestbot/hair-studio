import { put, del } from '@vercel/blob';
import { Redis } from '@upstash/redis';

const redis = new Redis({
  url: process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL,
  token: process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN,
});

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });

const num = (v, min, max, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

// Only accept known settings, clamped to the same ranges as the sliders
function cleanParams(p = {}) {
  return {
    azimuth: num(p.azimuth, -180, 180, 0),
    elevation: num(p.elevation, -89, 89, 60),
    offsetX: num(p.offsetX, -1, 1, 0),
    offsetY: num(p.offsetY, -1, 1, 0),
    scale: num(p.scale, 0.05, 3, 1),
    rotation: num(p.rotation, -180, 180, 0),
    fade: num(p.fade, 0.02, 0.8, 0.25),
    mode: p.mode === 'extend' ? 'extend' : 'clip',
    through: p.through !== false,
  };
}

const extOf = (type) => (type.split('/')[1] || 'png').replace('jpeg', 'jpg');

export async function GET() {
  const designs = await redis.lrange('designs', 0, 59); // newest first
  return json({ designs });
}

export async function POST(request) {
  const required = process.env.CONTRIBUTE_CODE;
  if (!required) return json({ error: 'Server is missing CONTRIBUTE_CODE' }, 500);

  let form;
  try {
    form = await request.formData();
  } catch {
    return json({ error: 'Bad request' }, 400);
  }

  if (form.get('code') !== required) return json({ error: 'Wrong passcode' }, 401);

  const name = String(form.get('name') || '').trim().slice(0, 40);
  const image = form.get('image');
  const thumb = form.get('thumb');

  if (!name) return json({ error: 'Name required' }, 400);
  if (!(image instanceof Blob) || !image.type.startsWith('image/') || image.size > 3_000_000)
    return json({ error: 'Bad image' }, 400);
  if (!(thumb instanceof Blob) || !thumb.type.startsWith('image/') || thumb.size > 500_000)
    return json({ error: 'Bad thumbnail' }, 400);

  let params;
  try {
    params = cleanParams(JSON.parse(String(form.get('params') || '{}')));
  } catch {
    return json({ error: 'Bad settings' }, 400);
  }

  const id = crypto.randomUUID();
  const [imgBlob, thumbBlob] = await Promise.all([
    put(`designs/${id}-image.${extOf(image.type)}`, image, {
      access: 'public',
      addRandomSuffix: true,
      contentType: image.type,
    }),
    put(`designs/${id}-thumb.${extOf(thumb.type)}`, thumb, {
      access: 'public',
      addRandomSuffix: true,
      contentType: thumb.type,
    }),
  ]);

  const design = {
    id,
    name,
    image: imgBlob.url,
    thumb: thumbBlob.url,
    params,
    createdAt: Date.now(),
  };

  await redis.lpush('designs', design);
  await redis.ltrim('designs', 0, 199); // keep the newest 200 entries
  return json({ design }, 201);
}

export async function DELETE(request) {
  // ADMIN_CODE restricts deleting to you; without it, the contributor passcode also works
  const adminCode = process.env.ADMIN_CODE || process.env.CONTRIBUTE_CODE;
  if (!adminCode) return json({ error: 'Server is missing ADMIN_CODE' }, 500);
  if (request.headers.get('x-admin-code') !== adminCode)
    return json({ error: 'Wrong admin passcode' }, 401);

  const id = new URL(request.url).searchParams.get('id');
  if (!id) return json({ error: 'Missing id' }, 400);

  const designs = await redis.lrange('designs', 0, -1);
  const target = designs.find((d) => d && d.id === id);
  if (!target) return json({ error: 'Not found' }, 404);

  // Remove from the list; if the exact-match removal finds nothing, rewrite the list without it
  const removed = await redis.lrem('designs', 1, target);
  if (!removed) {
    const rest = designs.filter((d) => d && d.id !== id);
    await redis.del('designs');
    if (rest.length) await redis.rpush('designs', ...rest);
  }

  // Then delete the stored images
  try {
    await del([target.image, target.thumb]);
  } catch (err) {
    console.error('Blob delete failed', err);
  }

  return json({ ok: true });
}