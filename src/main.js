import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { loadBust } from './viewer/model.js';
import { SurfaceDecal } from './editor/projection.js';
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

// The design: wrapped around the scalp, always least distorted where it sits
const decal = new SurfaceDecal(scalpMesh);
decal.apply(scalpMat);
requestRender();

// ---------- UI ----------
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

function syncUI() {
  $('size').value = decal.size;
  $('mode').value = decal.mode;
  $('map').value = decal.mapName;
  refreshReadouts();
}
syncUI();

$('file').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  currentBitmap = await readImage(f);
  decal.setImage(currentBitmap);
  requestRender();
});

$('size').addEventListener('input', (e) => {
  decal.setSize(Number(e.target.value));
  refreshReadouts();
});
$('mode').addEventListener('change', (e) => decal.setMode(e.target.value));
$('map').addEventListener('change', (e) => decal.setMap(e.target.value));

// Rotate is a jog dial: drag to turn the design, it springs back to the middle on release
let lastRot = 0;
$('rot').addEventListener('input', (e) => {
  const v = Number(e.target.value);
  decal.twist(decal.u.clone(), THREE.MathUtils.degToRad(v - lastRot));
  lastRot = v;
  refreshReadouts();
});
$('rot').addEventListener('change', () => {
  $('rot').value = 0;
  lastRot = 0;
  refreshReadouts();
});

$('reset').addEventListener('click', () => {
  decal.reset();
  requestRender();
});

$('toggle').addEventListener('click', () => $('panel').classList.toggle('collapsed'));

// ---------- Touch placement: touch the head to move the design, touch the background to move the head ----------

const canvas = renderer.domElement;
canvas.style.touchAction = 'none';
const viewportEl = $('viewport');

const wrapRad = (a) => Math.atan2(Math.sin(a), Math.cos(a));

const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();

// Point on the head under a screen position, or null if the ray misses
function pickHead(clientX, clientY) {
  const r = canvas.getBoundingClientRect();
  ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  camera.updateMatrixWorld();
  raycaster.setFromCamera(ndc, camera);
  const hit = raycaster.intersectObject(bust, true)[0];
  return hit ? hit.point : null;
}

// Direction from the head's centre to that point
function headDir(clientX, clientY) {
  const p = pickHead(clientX, clientY);
  return p ? decal.dirFromPoint(p) : null;
}

let gesture = 'none';            // 'none' | 'image' | 'orbit'
const fingers = new Map();       // pointerId -> { x, y, d }
const orbitPointers = new Set();
let prev = null;
let moveQueued = false;

function snapshot() {
  const pts = [...fingers.values()];
  for (const f of pts) f.d = headDir(f.x, f.y);
  if (pts.length === 1) return { n: 1, d: pts[0].d };
  const a = pts[0];
  const b = pts[1];
  return {
    n: 2,
    d: a.d && b.d ? a.d.clone().add(b.d).normalize() : null,
    dist: Math.hypot(b.x - a.x, b.y - a.y),
    angle: Math.atan2(-(b.y - a.y), b.x - a.x),
  };
}

function applyGesture(a, b) {
  // the surface point under your fingers stays under your fingers
  decal.translate(a.d, b.d);
  if (b.n === 2 && a.dist > 8) {
    decal.scaleAbout(b.d, b.dist / a.dist);
    decal.twist(b.d, wrapRad(b.angle - a.angle));
  }
  syncUI();
  requestRender();
}

function resetGesture() {
  fingers.clear();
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
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY, d: null });
      prev = snapshot();
      return;
    }

    if (gesture === 'orbit') {
      orbitPointers.add(e.pointerId);
      return;
    }

    // first touch decides who owns the gesture
    if (primary && currentBitmap && pickHead(e.clientX, e.clientY)) {
      gesture = 'image';
      e.stopPropagation();
      canvas.setPointerCapture(e.pointerId);
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY, d: null });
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
  if (gesture !== 'image' || !fingers.has(e.pointerId)) return;
  fingers.set(e.pointerId, { x: e.clientX, y: e.clientY, d: null });
  if (moveQueued) return;
  moveQueued = true;
  requestAnimationFrame(() => {
    moveQueued = false;
    if (gesture !== 'image' || fingers.size === 0) return;
    const cur = snapshot();
    if (prev && prev.n === cur.n && prev.d && cur.d) applyGesture(prev, cur);
    prev = cur; // after a miss the next frame just re-baselines, so nothing jumps
  });
});

function endPointer(e) {
  if (fingers.delete(e.pointerId)) {
    prev = fingers.size ? snapshot() : null; // avoids a jump when a finger lifts
  }
  orbitPointers.delete(e.pointerId);
  if (fingers.size === 0 && orbitPointers.size === 0) {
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
    if (!currentBitmap) return;
    const d = headDir(e.clientX, e.clientY);
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    decal.scaleAbout(d, Math.exp(-e.deltaY * 0.001));
    syncUI();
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
    canvas.style.cursor = currentBitmap && pickHead(clientX, clientY) ? 'grab' : '';
  });
});

// Put the design where the camera is looking, upright on screen
$('fromView').addEventListener('click', () => {
  const dir = new THREE.Vector3();
  camera.getWorldDirection(dir);
  raycaster.set(camera.position, dir);
  const hit = raycaster.intersectObject(bust, true)[0];
  const u = hit
    ? decal.dirFromPoint(hit.point)
    : camera.position.clone().sub(decal.center).normalize();
  const upHint = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
  decal.placeAt(u, upHint);
  requestRender();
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

// Turn the camera to look at a direction from the head
function lookAtDirection(dir) {
  const d = camera.position.distanceTo(controls.target);
  camera.position.copy(controls.target).addScaledVector(dir.clone().normalize(), d);
  controls.update();
}

async function applyDesign(design) {
  try {
    const res = await fetch(design.image);
    currentBitmap = await createImageBitmap(await res.blob());
    decal.setImage(currentBitmap);
    decal.setParams(design.params);
    syncUI();
    lookAtDirection(decal.u);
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
    await saveDesign({ name, params: decal.getParams(), imageBlob, thumbBlob, code });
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