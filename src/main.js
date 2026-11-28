import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { loadBust } from './viewer/model.js';
import { ProjectionBaker } from './editor/projection.js';
import { readImage } from './editor/upload.js';
import { listDesigns, saveDesign, bitmapToBlob } from './gallery.js';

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

// ---------- Gallery ----------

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

function renderGallery(designs) {
  const el = $('gallery');
  el.replaceChildren();
  for (const d of designs) {
    const b = document.createElement('button');
    b.className = 'card';
    const img = document.createElement('img');
    img.src = d.thumb;
    img.alt = d.name;
    img.loading = 'lazy';
    const label = document.createElement('span');
    label.textContent = d.name; // textContent, never innerHTML, since names come from other people
    b.append(img, label);
    b.addEventListener('click', () => applyDesign(d));
    el.append(b);
  }
}

async function refreshGallery() {
  try {
    renderGallery(await listDesigns());
  } catch {
    // no backend (for example plain `npm run dev`): leave the gallery hidden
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

function getCode() {
  let code = null;
  try { code = localStorage.getItem('contribCode'); } catch {}
  if (!code) {
    code = prompt('Contributor passcode:');
    if (code) { try { localStorage.setItem('contribCode', code); } catch {} }
  }
  return code;
}

$('save').addEventListener('click', async () => {
  if (!currentBitmap) return alert('Upload an image first.');
  const name = (prompt('Name this look:') || '').trim();
  if (!name) return;
  const code = getCode();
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
    if (err.status === 401) {
      try { localStorage.removeItem('contribCode'); } catch {}
    }
    alert(err.message || 'Save failed');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Save to gallery';
  }
});

refreshGallery();
setInterval(() => {
  if (document.visibilityState === 'visible') refreshGallery();
}, 30000); // pick up other people's designs