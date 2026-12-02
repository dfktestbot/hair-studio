import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { loadBust } from './viewer/model.js';
import { ProjectionBaker } from './editor/projection.js';
import { readImage } from './editor/upload.js';
import { listDesigns, saveDesign, deleteDesign, bitmapToBlob } from './gallery.js';

// Renderer
const container = document.getElementById('viewport');
const renderer = new THREE.WebGLRenderer({
  antialias: true,
  powerPreference: 'high-performance',
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
container.appendChild(renderer.domElement);

// Scene, camera, lights
const scene = new THREE.Scene();
scene.background = new THREE.Color(0xdddddd);
const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 100);
scene.add(new THREE.HemisphereLight(0xffffff, 0x666666, 1.5));
const key = new THREE.DirectionalLight(0xffffff, 2);
key.position.set(2, 3, 4);
scene.add(key);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;

// Render only when something changed
let dirty = true;
const requestRender = () => { dirty = true; };
controls.addEventListener('change', requestRender);

function resize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  requestRender();
}
window.addEventListener('resize', resize);
resize();

renderer.setAnimationLoop(() => {
  if (controls.update()) dirty = true;
  if (!dirty) return;
  dirty = false;
  renderer.render(scene, camera);
});

// Load the bust
let bust, scalpMat, scalpMesh;
try {
  ({ scene: bust, scalpMat, scalpMesh } = await loadBust('/models/bust-mobile-webp.glb', 'hair_dye'));
} catch (err) {
  console.error(err);
  document.body.insertAdjacentHTML(
    'afterbegin',
    `<pre style="position:fixed;top:0;left:0;right:0;z-index:9;margin:0;padding:8px;background:#fff;color:red;white-space:pre-wrap">${err}</pre>`
  );
  throw err;
}
scene.add(bust);

// Frame the model automatically
const box = new THREE.Box3().setFromObject(bust);
const center = box.getCenter(new THREE.Vector3());
const size = box.getSize(new THREE.Vector3()).length();
controls.target.copy(center);
camera.position.copy(center).add(new THREE.Vector3(0, 0, size * 1.2));
camera.near = size / 100;
camera.far = size * 10;
camera.updateProjectionMatrix();

// Live projection onto the scalp material
const baker = new ProjectionBaker(renderer, scalpMesh);
baker.applyTo(scalpMat);
requestRender();

// UI helpers
const $ = (id) => document.getElementById(id);
let currentBitmap = null; // the image currently on the scalp

['input', 'change', 'click'].forEach((ev) =>
  $('panel').addEventListener(ev, requestRender)
);

function refreshReadouts() {
  document.querySelectorAll('input[type="range"]').forEach((r) => {
    const out = r.parentElement.querySelector('output');
    if (out) out.textContent = Number(r.value).toFixed(Number(r.step) < 1 ? 2 : 0);
  });
}
document.querySelectorAll('input[type="range"]').forEach((r) =>
  r.addEventListener('input', refreshReadouts)
);
refreshReadouts();

function syncSliders(p) {
  $('az').value = Math.round(p.azimuth);
  $('el').value = Math.round(p.elevation);
  $('x').value = p.offsetX;
  $('y').value = p.offsetY;
  $('scale').value = p.scale;
  $('rot').value = p.rotation;
  $('fade').value = p.fade;
  $('mode').value = p.mode;
  $('through').checked = p.through;
  refreshReadouts();
}

// Upload and controls
$('file').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  currentBitmap = await readImage(f);
  baker.setImage(currentBitmap);
  requestRender();
});

const bind = (id, key) =>
  $(id).addEventListener('input', (e) =>
    baker.update({ [key]: Number(e.target.value) })
  );
bind('az', 'azimuth');
bind('el', 'elevation');
bind('x', 'offsetX');
bind('y', 'offsetY');
bind('scale', 'scale');
bind('rot', 'rotation');
bind('fade', 'fade');

$('mode').addEventListener('change', (e) => baker.update({ mode: e.target.value }));
$('through').addEventListener('change', (e) => baker.update({ through: e.target.checked }));

$('fromView').addEventListener('click', () => {
  const { azimuth, elevation } = baker.setViewFromCamera(camera, controls.target);
  $('az').value = Math.round(azimuth);
  $('el').value = Math.round(Math.max(-30, Math.min(89, elevation)));
  refreshReadouts();
});

$('toggle').addEventListener('click', () => $('panel').classList.toggle('collapsed'));
// ---------- Touch placement: touch the head to move the design, touch the background to move the head ----------

const canvas = renderer.domElement;
canvas.style.touchAction = 'none';
const viewportEl = $('viewport');

const clamp = THREE.MathUtils.clamp;
const wrapRad = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const wrapDeg = (d) => ((((d + 180) % 360) + 360) % 360) - 180;

const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();

// Is this screen point on the head?
function overHead(clientX, clientY) {
  const r = canvas.getBoundingClientRect();
  ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  camera.updateMatrixWorld();
  raycaster.setFromCamera(ndc, camera);
  return raycaster.intersectObject(bust, true).length > 0;
}

let gesture = 'none';              // 'none' | 'image' | 'orbit'
const imagePointers = new Map();   // pointerId -> { x, y } in client pixels
const orbitPointers = new Set();
let prev = null;

// If the camera has moved since the projection was set, re-project from the current view
function alignProjectorToView() {
  const dir = camera.position.clone().sub(controls.target).normalize();
  const az = THREE.MathUtils.radToDeg(Math.atan2(dir.x, dir.z));
  const el = THREE.MathUtils.radToDeg(Math.asin(clamp(dir.y, -1, 1)));
  const p = baker.params;
  const dAz = Math.abs(wrapDeg(az - p.azimuth));
  const dEl = Math.abs(el - clamp(p.elevation, -89, 89));
  if (dAz > 0.5 || dEl > 0.5) {
    baker.setViewFromCamera(camera, controls.target);
    syncSliders(baker.params);
  }
}

// Converts screen pixels into the projector's units, measured from the scalp centre
function projUnits() {
  const rect = canvas.getBoundingClientRect();
  camera.updateMatrixWorld();
  const dC = camera.position.distanceTo(baker.center);
  const worldPerPx = (2 * dC * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) / rect.height;
  const k = worldPerPx / baker.radius;
  const c = baker.center.clone().project(camera);
  const cx = (c.x * 0.5 + 0.5) * rect.width + rect.left;
  const cy = (-c.y * 0.5 + 0.5) * rect.height + rect.top;
  return (px, py) => ({ x: (px - cx) * k, y: -(py - cy) * k });
}

function snapshot() {
  const pts = [...imagePointers.values()];
  const to = projUnits();
  if (pts.length === 1) return { n: 1, mid: to(pts[0].x, pts[0].y) };
  const a = pts[0];
  const b = pts[1];
  return {
    n: 2,
    mid: to((a.x + b.x) / 2, (a.y + b.y) / 2),
    dist: Math.hypot(b.x - a.x, b.y - a.y),
    angle: Math.atan2(-(b.y - a.y), b.x - a.x),
  };
}

function applyGesture(a, b) {
  const p = baker.params;
  let cx = p.offsetX;
  let cy = p.offsetY;
  let scale = p.scale;
  let rotation = p.rotation;

  if (b.n === 1) {
    cx += b.mid.x - a.mid.x;
    cy += b.mid.y - a.mid.y;
  } else if (a.dist > 0) {
    const newScale = clamp(scale * (b.dist / a.dist), 0.05, 3);
    const r = newScale / scale;
    const dTheta = wrapRad(b.angle - a.angle);
    const vx = cx - a.mid.x;
    const vy = cy - a.mid.y;
    const cos = Math.cos(dTheta);
    const sin = Math.sin(dTheta);
    // scale and rotate the image about the point between your fingers
    cx = b.mid.x + (vx * cos - vy * sin) * r;
    cy = b.mid.y + (vx * sin + vy * cos) * r;
    scale = newScale;
    rotation = wrapDeg(rotation + THREE.MathUtils.radToDeg(dTheta));
  }

  baker.update({
    offsetX: clamp(cx, -1, 1),
    offsetY: clamp(cy, -1, 1),
    scale,
    rotation,
  });
  syncSliders(baker.params);
  requestRender();
}

function resetGesture() {
  imagePointers.clear();
  orbitPointers.clear();
  prev = null;
  gesture = 'none';
  canvas.style.cursor = '';
}

// Runs before the orbit controls see the event, so it can claim touches that start on the head
viewportEl.addEventListener(
  'pointerdown',
  (e) => {
    const primary = e.pointerType !== 'mouse' || e.button === 0;

    if (gesture === 'image') {
      // an extra finger joins the design gesture
      e.stopPropagation();
      canvas.setPointerCapture(e.pointerId);
      imagePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      prev = snapshot();
      return;
    }

    if (gesture === 'orbit') {
      orbitPointers.add(e.pointerId);
      return;
    }

    // first touch decides who owns the gesture
    if (primary && currentBitmap && overHead(e.clientX, e.clientY)) {
      gesture = 'image';
      e.stopPropagation();
      alignProjectorToView();
      canvas.setPointerCapture(e.pointerId);
      imagePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      prev = snapshot();
      canvas.style.cursor = 'grabbing';
    } else {
      gesture = 'orbit';
      orbitPointers.add(e.pointerId);
    }
  },
  { capture: true }
);

canvas.addEventListener('pointermove', (e) => {
  if (gesture !== 'image' || !imagePointers.has(e.pointerId)) return;
  imagePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  const cur = snapshot();
  if (prev && prev.n === cur.n) applyGesture(prev, cur);
  prev = cur;
});

function endPointer(e) {
  if (imagePointers.delete(e.pointerId)) {
    prev = imagePointers.size ? snapshot() : null; // avoids a jump when a finger lifts
  }
  orbitPointers.delete(e.pointerId);
  if (imagePointers.size === 0 && orbitPointers.size === 0) {
    gesture = 'none';
    canvas.style.cursor = '';
  }
}
window.addEventListener('pointerup', endPointer, { capture: true });
window.addEventListener('pointercancel', endPointer, { capture: true });
window.addEventListener('blur', resetGesture);

// Mouse wheel: over the head it scales the design, elsewhere it zooms the camera
viewportEl.addEventListener(
  'wheel',
  (e) => {
    if (!currentBitmap || !overHead(e.clientX, e.clientY)) return;
    e.preventDefault();
    e.stopPropagation();
    alignProjectorToView();
    const m = projUnits()(e.clientX, e.clientY);
    const p = baker.params;
    const newScale = clamp(p.scale * Math.exp(-e.deltaY * 0.001), 0.05, 3);
    const r = newScale / p.scale;
    baker.update({
      scale: newScale,
      offsetX: clamp(m.x + (p.offsetX - m.x) * r, -1, 1),
      offsetY: clamp(m.y + (p.offsetY - m.y) * r, -1, 1),
    });
    syncSliders(baker.params);
    requestRender();
  },
  { passive: false, capture: true }
);

// Mouse hover: show a grab cursor over the head when there is a design to move
let hoverQueued = false;
viewportEl.addEventListener('pointermove', (e) => {
  if (e.pointerType !== 'mouse' || gesture !== 'none' || hoverQueued) return;
  hoverQueued = true;
  const { clientX, clientY } = e;
  requestAnimationFrame(() => {
    hoverQueued = false;
    canvas.style.cursor = currentBitmap && overHead(clientX, clientY) ? 'grab' : '';
  });
});
// ---------- Gallery ----------

const sheet = $('gallerySheet');
let manage = false;

function openGallery() {
  sheet.classList.add('open');
  refreshGallery();
}
function closeGallery() {
  sheet.classList.remove('open');
}
$('galleryBtn').addEventListener('click', openGallery);
$('galleryClose').addEventListener('click', closeGallery);
sheet.addEventListener('click', (e) => {
  if (e.target === sheet) closeGallery(); // tap the dark area to close
});
$('manage').addEventListener('click', () => {
  manage = !manage;
  $('manage').textContent = manage ? 'Done' : 'Manage';
  sheet.classList.toggle('managing', manage);
});

function moveCameraTo(azimuth, elevation) {
  const d = camera.position.distanceTo(controls.target);
  const a = THREE.MathUtils.degToRad(azimuth);
  const e = THREE.MathUtils.degToRad(elevation);
  camera.position.set(
    controls.target.x + d * Math.sin(a) * Math.cos(e),
    controls.target.y + d * Math.sin(e),
    controls.target.z + d * Math.cos(a) * Math.cos(e)
  );
  controls.update();
}

async function applyDesign(design) {
  try {
    const res = await fetch(design.image);
    currentBitmap = await createImageBitmap(await res.blob());
    baker.setImage(currentBitmap);
    baker.update(design.params);
    syncSliders(baker.params);
    moveCameraTo(design.params.azimuth, design.params.elevation);
    requestRender();
  } catch (err) {
    console.error(err);
    alert('Could not load that design.');
  }
}

function getStored(key, promptText) {
  let value = null;
  try { value = localStorage.getItem(key); } catch {}
  if (!value) {
    value = prompt(promptText);
    if (value) { try { localStorage.setItem(key, value); } catch {} }
  }
  return value;
}
function clearStored(key) {
  try { localStorage.removeItem(key); } catch {}
}

async function removeDesign(d) {
  if (!confirm(`Delete "${d.name}"?`)) return;
  const code = getStored('adminCode', 'Admin passcode:');
  if (!code) return;
  try {
    await deleteDesign(d.id, code);
    await refreshGallery();
  } catch (err) {
    if (err.status === 401) clearStored('adminCode');
    alert(err.message || 'Delete failed');
  }
}

function renderGallery(list) {
  const grid = $('galleryGrid');
  grid.replaceChildren();
  $('galleryEmpty').hidden = list.length > 0;

  for (const d of list) {
    const card = document.createElement('div');
    card.className = 'card';

    const open = document.createElement('button');
    open.className = 'open';
    const img = document.createElement('img');
    img.src = d.thumb;
    img.alt = d.name;
    img.loading = 'lazy';
    const label = document.createElement('span');
    label.textContent = d.name; // textContent, never innerHTML, since names come from other people
    open.append(img, label);
    open.addEventListener('click', () => {
      if (manage) return;
      closeGallery();
      applyDesign(d);
    });

    const del = document.createElement('button');
    del.className = 'del';
    del.textContent = '\u00d7';
    del.setAttribute('aria-label', `Delete ${d.name}`);
    del.addEventListener('click', () => removeDesign(d));

    card.append(open, del);
    grid.append(card);
  }
}

async function refreshGallery() {
  try {
    renderGallery(await listDesigns());
  } catch {
    // no backend (for example plain `npm run dev`): leave the gallery empty
  }
}

// Square snapshot of the current 3D view
function captureThumb(sizePx = 384) {
  renderer.render(scene, camera); // render right before copying so the canvas isn't blank
  const src = renderer.domElement;
  const s = Math.min(src.width, src.height);
  const c = document.createElement('canvas');
  c.width = c.height = sizePx;
  c.getContext('2d').drawImage(
    src, (src.width - s) / 2, (src.height - s) / 2, s, s, 0, 0, sizePx, sizePx
  );
  return new Promise((res) => c.toBlob(res, 'image/jpeg', 0.8));
}

$('save').addEventListener('click', async () => {
  if (!currentBitmap) return alert('Upload an image first.');
  const name = (prompt('Name this look:') || '').trim();
  if (!name) return;
  const code = getStored('contribCode', 'Contributor passcode:');
  if (!code) return;

  const btn = $('save');
  btn.disabled = true;
  btn.textContent = 'Saving...';
  try {
    const [imageBlob, thumbBlob] = await Promise.all([
      bitmapToBlob(currentBitmap, 1024),
      captureThumb(),
    ]);
    await saveDesign({ name, params: baker.params, imageBlob, thumbBlob, code });
    await refreshGallery();
  } catch (err) {
    if (err.status === 401) clearStored('contribCode');
    alert(err.message || 'Save failed');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Save to gallery';
  }
});

// While the gallery is open, pick up other people's designs
setInterval(() => {
  if (sheet.classList.contains('open') && document.visibilityState === 'visible') {
    refreshGallery();
  }
}, 15000);