import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { loadBust } from './viewer/model.js';
import { ProjectionBaker } from './editor/projection.js';
import { readImage } from './editor/upload.js';

// Renderer
const container = document.getElementById('viewport');
const renderer = new THREE.WebGLRenderer({
  antialias: true,
  powerPreference: 'high-performance',
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5)); // lighter on phones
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
  if (controls.update()) dirty = true; // true while the camera is still moving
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

// UI
const $ = (id) => document.getElementById(id);
// Any interaction with the control panel triggers a redraw
['input', 'change', 'click'].forEach((ev) =>
  $('panel').addEventListener(ev, requestRender)
);

$('file').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (f) {
    baker.setImage(await readImage(f));
    requestRender();
  }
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

// Value readouts next to each slider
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

// Like Blender's "project from view": use the direction you're currently looking from
$('fromView').addEventListener('click', () => {
  const { azimuth, elevation } = baker.setViewFromCamera(camera, controls.target);
  $('az').value = Math.round(azimuth);
  $('el').value = Math.round(Math.max(-30, Math.min(89, elevation)));
  refreshReadouts();
});

// Collapse / expand the control sheet
$('toggle').addEventListener('click', () => $('panel').classList.toggle('collapsed'));