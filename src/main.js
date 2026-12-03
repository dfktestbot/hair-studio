import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { loadBust } from './viewer/model.js';
import { SurfaceDecal } from './editor/projection.js';
import { readImage } from './editor/upload.js';
import { listDesigns, saveDesign, deleteDesign, bitmapToBlob } from './gallery.js';

const $ = (id) => document.getElementById(id);

const container = $('viewport');
const renderer = new THREE.WebGLRenderer({
  antialias: true,
  powerPreference: 'high-performance',
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
container.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0xdddddd);
const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 100);
scene.add(new THREE.HemisphereLight(0xffffff, 0x666666, 1.5));
const key = new THREE.DirectionalLight(0xffffff, 2);
key.position.set(2, 3, 4);
scene.add(key);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;

let dirty = true;
const requestRender = () => {
  dirty = true;
};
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

const box = new THREE.Box3().setFromObject(bust);
const center = box.getCenter(new THREE.Vector3());
const size = box.getSize(new THREE.Vector3()).length();
controls.target.copy(center);
camera.position.copy(center).add(new THREE.Vector3(0, 0, size * 1.2));
camera.near = size / 100;
camera.far = size * 10;
camera.updateProjectionMatrix();

const VIEW_DIRS = {
  front: new THREE.Vector3(0, 0.08, 1).normalize(),
  crown: new THREE.Vector3(0, 1, 0.15).normalize(),
  left: new THREE.Vector3(-1, 0.08, 0).normalize(),
  right: new THREE.Vector3(1, 0.08, 0).normalize(),
  back: new THREE.Vector3(0, 0.08, -1).normalize(),
  threeQuarter: new THREE.Vector3(0.55, 0.22, 0.8).normalize(),
};

function applyViewPreset(preset) {
  const dir = VIEW_DIRS[preset];
  if (!dir) return;
  const dist = size * 1.2;
  controls.target.copy(center);
  camera.position.copy(center).addScaledVector(dir, dist);
  controls.update();
  requestRender();
}

$('viewPreset').addEventListener('change', (e) => {
  applyViewPreset(e.target.value);
});

controls.addEventListener('start', () => {
  if ($('viewPreset').value !== 'free') {
    $('viewPreset').value = 'free';
  }
});

const decal = new SurfaceDecal(scalpMesh);
decal.apply(scalpMat);
requestRender();

// ---------- UI ----------
['input', 'change', 'click'].forEach((ev) =>
  $('panel').addEventListener(ev, requestRender)
);

function refreshReadouts() {
  document.querySelectorAll('input[type="range"]').forEach((r) => {
    const out = r.parentElement.querySelector('output');
    if (out) out.textContent = Number(r.value).toFixed(Number(r.step) < 1 ? 2 : 0);
  });
}

function renderLayersUI() {
  const listEl = $('layerList');
  const emptyEl = $('layerEmpty');
  listEl.replaceChildren();

  const count = decal.layers.length;
  emptyEl.hidden = count > 0;

  // Render topmost layer first so overlap order is intuitive
  for (let i = count - 1; i >= 0; i--) {
    const layer = decal.layers[i];
    const isActive = i === decal.activeIndex;

    const item = document.createElement('div');
    item.className = `layer-item${isActive ? ' active' : ''}${layer.locked ? ' locked' : ''}`;

    const selectBtn = document.createElement('button');
    selectBtn.type = 'button';
    selectBtn.className = 'layer-select';
    selectBtn.textContent = `${i + 1}. ${layer.name}${layer.locked ? ' [Confirmed]' : ' [Editing]'}`;
    selectBtn.addEventListener('click', () => {
      decal.selectLayer(i);
      syncUI();
      requestRender();
    });

    const lockBtn = document.createElement('button');
    lockBtn.type = 'button';
    lockBtn.className = 'mini-btn';
    lockBtn.textContent = layer.locked ? 'Unlock' : 'Confirm';
    lockBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      decal.toggleLock(i);
      if (i === decal.activeIndex) syncUI();
      else renderLayersUI();
      requestRender();
    });

    const upBtn = document.createElement('button');
    upBtn.type = 'button';
    upBtn.className = 'mini-btn';
    upBtn.textContent = '↑';
    upBtn.title = 'Bring forward (overlap higher)';
    upBtn.disabled = i === count - 1;
    upBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      decal.moveLayer(i, i + 1);
      syncUI();
      requestRender();
    });

    const downBtn = document.createElement('button');
    downBtn.type = 'button';
    downBtn.className = 'mini-btn';
    downBtn.textContent = '↓';
    downBtn.title = 'Send backward';
    downBtn.disabled = i === 0;
    downBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      decal.moveLayer(i, i - 1);
      syncUI();
      requestRender();
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'mini-btn danger';
    delBtn.textContent = '×';
    delBtn.title = 'Remove layer';
    delBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      decal.removeLayer(i);
      syncUI();
      requestRender();
    });

    item.append(selectBtn, lockBtn, upBtn, downBtn, delBtn);
    listEl.append(item);
  }
}

function syncUI() {
  const active = decal.activeLayer;
  const isLocked = !active || Boolean(active.locked);

  $('size').value = decal.size;
  $('mode').value = decal.mode;
  $('map').value = decal.mapName;

  $('size').disabled = isLocked;
  $('rot').disabled = isLocked;
  $('mode').disabled = isLocked;
  $('map').disabled = isLocked;
  $('fromView').disabled = isLocked;
  $('reset').disabled = isLocked;

  if (!active) {
    $('confirmLayer').disabled = true;
    $('confirmLayer').textContent = 'Confirm placement';
    $('layerStatus').textContent = 'No image placed yet.';
  } else if (active.locked) {
    $('confirmLayer').disabled = false;
    $('confirmLayer').textContent = 'Unlock to edit';
    $('layerStatus').textContent = `"${active.name}" is confirmed (locked). Unlock to move or resize.`;
  } else {
    $('confirmLayer').disabled = false;
    $('confirmLayer').textContent = 'Confirm placement';
    $('layerStatus').textContent = `Editing "${active.name}" — drag head to position, then confirm.`;
  }

  refreshReadouts();
  renderLayersUI();
}
syncUI();

$('file').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    const bmp = await readImage(f);
    const label = f.name.replace(/\.[^.]+$/, '') || `Layer ${decal.layers.length + 1}`;
    decal.addLayer(bmp, label);
    syncUI();
    requestRender();
  } catch (err) {
    console.error(err);
    alert(err.message || 'Could not add image.');
  } finally {
    e.target.value = '';
  }
});

$('confirmLayer').addEventListener('click', () => {
  if (!decal.activeLayer) return;
  decal.toggleLock(decal.activeIndex);
  syncUI();
  requestRender();
});

$('size').addEventListener('input', (e) => {
  decal.setSize(Number(e.target.value));
  refreshReadouts();
});
$('mode').addEventListener('change', (e) => decal.setMode(e.target.value));
$('map').addEventListener('change', (e) => decal.setMap(e.target.value));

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
  syncUI();
  requestRender();
});

$('toggle').addEventListener('click', () => $('panel').classList.toggle('collapsed'));

// ---------- Touch placement ----------

const canvas = renderer.domElement;
canvas.style.touchAction = 'none';
const viewportEl = $('viewport');

const wrapRad = (a) => Math.atan2(Math.sin(a), Math.cos(a));

const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();

function canEditActive() {
  return Boolean(decal.activeLayer && !decal.activeLayer.locked);
}

function pickHead(clientX, clientY) {
  const r = canvas.getBoundingClientRect();
  ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  camera.updateMatrixWorld();
  raycaster.setFromCamera(ndc, camera);
  const hit = raycaster.intersectObject(bust, true)[0];
  return hit ? hit.point : null;
}

function headDir(clientX, clientY) {
  const p = pickHead(clientX, clientY);
  return p ? decal.dirFromPoint(p) : null;
}

let gesture = 'none';
const fingers = new Map();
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
  if (!canEditActive()) return;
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

viewportEl.addEventListener(
  'pointerdown',
  (e) => {
    const primary = e.pointerType !== 'mouse' || e.button === 0;

    if (gesture === 'image') {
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

    if (primary && canEditActive() && pickHead(e.clientX, e.clientY)) {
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
    prev = cur;
  });
});

function endPointer(e) {
  if (fingers.delete(e.pointerId)) {
    prev = fingers.size ? snapshot() : null;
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

viewportEl.addEventListener(
  'wheel',
  (e) => {
    if (!canEditActive()) return;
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

let hoverQueued = false;
viewportEl.addEventListener('pointermove', (e) => {
  if (e.pointerType !== 'mouse' || gesture !== 'none' || hoverQueued) return;
  hoverQueued = true;
  const { clientX, clientY } = e;
  requestAnimationFrame(() => {
    hoverQueued = false;
    canvas.style.cursor = canEditActive() && pickHead(clientX, clientY) ? 'grab' : '';
  });
});

$('fromView').addEventListener('click', () => {
  if (!canEditActive()) return;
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
  if (e.target === sheet) closeGallery();
});
$('manage').addEventListener('click', () => {
  manage = !manage;
  $('manage').textContent = manage ? 'Done' : 'Manage';
  sheet.classList.toggle('managing', manage);
});

function lookAtDirection(dir) {
  const d = camera.position.distanceTo(controls.target);
  camera.position.copy(controls.target).addScaledVector(dir.clone().normalize(), d);
  controls.update();
}

async function applyDesign(design) {
  try {
    const res = await fetch(design.image);
    const bmp = await createImageBitmap(await res.blob());
    decal.clearLayers();
    decal.addLayer(bmp, design.name || 'Design');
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
    label.textContent = d.name;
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
    // no backend
  }
}

function captureThumb(sizePx = 384) {
  renderer.render(scene, camera);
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
  if (!decal.activeLayer) return alert('Add an image first.');
  const name = (prompt('Name this look:') || '').trim();
  if (!name) return;
  const code = getStored('contribCode', 'Contributor passcode:');
  if (!code) return;

  const btn = $('save');
  btn.disabled = true;
  btn.textContent = 'Saving...';
  try {
    const [imageBlob, thumbBlob] = await Promise.all([
      bitmapToBlob(decal.activeLayer.bitmap, 1024),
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

setInterval(() => {
  if (sheet.classList.contains('open') && document.visibilityState === 'visible') {
    refreshGallery();
  }
}, 15000);