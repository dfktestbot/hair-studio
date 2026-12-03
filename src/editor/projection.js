import * as THREE from 'three';

const MIN_SIZE = 0.05;
const MAX_SIZE = 3;
const MAX_LAYERS = 6;

const RADIAL = {
  balanced: { id: 0, f: (t) => t, inv: (r) => r },
  shapes: {
    id: 1,
    f: (t) => 2 * Math.tan(Math.min(t, 3.0) / 2),
    inv: (r) => 2 * Math.atan(r / 2),
  },
  size: {
    id: 2,
    f: (t) => 2 * Math.sin(t / 2),
    inv: (r) => 2 * Math.asin(Math.min(1, r / 2)),
  },
};

function buildFragmentShader() {
  let decls = `
    varying vec3 vPWorldPos;
    float pRadial(float t, float mapType) {
      if (mapType < 0.5) return t;
      if (mapType < 1.5) return 2.0 * tan(0.5 * min(t, 3.0));
      return 2.0 * sin(0.5 * t);
    }
  `;
  let body = '';

  for (let i = 0; i < MAX_LAYERS; i++) {
    decls += `
      uniform sampler2D uPImg${i};
      uniform float uPHas${i};
      uniform vec3 uPCenter${i};
      uniform vec3 uPU${i};
      uniform vec3 uPT1${i};
      uniform vec3 uPT2${i};
      uniform float uPR${i};
      uniform float uPSize${i};
      uniform float uPAspect${i};
      uniform float uPExtend${i};
      uniform float uPMapType${i};
    `;

    body += `
      if (uPHas${i} > 0.5) {
        vec3 pd${i} = normalize(vPWorldPos - uPCenter${i});
        float pcos${i} = dot(pd${i}, uPU${i});
        float psin${i} = length(cross(uPU${i}, pd${i}));
        float ptheta${i} = atan(psin${i}, pcos${i});
        vec2 pm${i} = vec2(dot(pd${i}, uPT1${i}), dot(pd${i}, uPT2${i}));
        float plen${i} = length(pm${i});
        vec2 pdir${i} = plen${i} > 1e-5 ? pm${i} / plen${i} : vec2(0.0);
        vec2 pq${i} = pdir${i} * pRadial(ptheta${i}, uPMapType${i}) * uPR${i};
        vec2 pext${i} = uPAspect${i} >= 1.0 ? vec2(1.0, 1.0 / uPAspect${i}) : vec2(uPAspect${i}, 1.0);
        vec2 piuv${i} = pq${i} / (uPSize${i} * pext${i}) + 0.5;
        vec4 ptex${i} = texture2D(uPImg${i}, clamp(piuv${i}, 0.0, 1.0));
        float pin${i} = (uPExtend${i} > 0.5 ||
          (piuv${i}.x >= 0.0 && piuv${i}.x <= 1.0 && piuv${i}.y >= 0.0 && piuv${i}.y <= 1.0)) ? 1.0 : 0.0;
        diffuseColor.rgb = mix(diffuseColor.rgb, ptex${i}.rgb, ptex${i}.a * pin${i});
      }
    `;
  }

  return { decls, body: `{\n${body}\n}` };
}

const { decls: FRAG_DECL, body: FRAG_BODY } = buildFragmentShader();

function worldPoints(mesh) {
  const pos = mesh.geometry.attributes.position;
  const pts = [];
  for (let i = 0; i < pos.count; i++) {
    pts.push(new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld));
  }
  return pts;
}

function fitSphere(points) {
  const box = new THREE.Box3().setFromPoints(points);
  const fallback = {
    center: box.getCenter(new THREE.Vector3()),
    radius: box.getSize(new THREE.Vector3()).length() / 2,
  };

  const n = points.length;
  if (n < 10) return fallback;

  const mean = new THREE.Vector3();
  for (const p of points) mean.add(p);
  mean.divideScalar(n);

  let s2 = 0;
  for (const p of points) s2 += p.distanceToSquared(mean);
  const s = Math.sqrt(s2 / n) || 1;

  const A = Array.from({ length: 4 }, () => new Float64Array(5));
  for (const p of points) {
    const x = (p.x - mean.x) / s;
    const y = (p.y - mean.y) / s;
    const z = (p.z - mean.z) / s;
    const row = [2 * x, 2 * y, 2 * z, -1];
    const b = x * x + y * y + z * z;
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) A[i][j] += row[i] * row[j];
      A[i][4] += row[i] * b;
    }
  }

  for (let i = 0; i < 4; i++) {
    let piv = i;
    for (let r = i + 1; r < 4; r++) if (Math.abs(A[r][i]) > Math.abs(A[piv][i])) piv = r;
    [A[i], A[piv]] = [A[piv], A[i]];
    const d = A[i][i];
    if (Math.abs(d) < 1e-12) return fallback;
    for (let r = i + 1; r < 4; r++) {
      const f = A[r][i] / d;
      for (let c = i; c < 5; c++) A[r][c] -= f * A[i][c];
    }
  }
  const m = new Float64Array(4);
  for (let i = 3; i >= 0; i--) {
    let sum = A[i][4];
    for (let j = i + 1; j < 4; j++) sum -= A[i][j] * m[j];
    m[i] = sum / A[i][i];
  }

  const c = new THREE.Vector3(m[0], m[1], m[2]);
  const r2 = c.lengthSq() - m[3];
  const radius = Math.sqrt(r2) * s;
  const center = c.multiplyScalar(s).add(mean);
  if (!Number.isFinite(radius) || radius <= 0 || !Number.isFinite(center.x + center.y + center.z)) {
    return fallback;
  }
  return { center, radius };
}

function perpendicular(u) {
  const a = Math.abs(u.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  return new THREE.Vector3().crossVectors(u, a).normalize();
}

function bitmapToTexture(bitmap) {
  const c = document.createElement('canvas');
  c.width = bitmap.width;
  c.height = bitmap.height;
  c.getContext('2d').drawImage(bitmap, 0, 0);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

const clamp = THREE.MathUtils.clamp;
const round5 = (n) => Math.round(n * 1e5) / 1e5;

export class SurfaceDecal {
  constructor(scalpMesh) {
    scalpMesh.updateWorldMatrix(true, false);
    const pts = worldPoints(scalpMesh);
    const fit = fitSphere(pts);
    this.center = fit.center;
    this.R = fit.radius;

    let top = pts[0];
    for (const p of pts) if (p.y > top.y) top = p;
    this.dirTop = top.clone().sub(this.center).normalize();

    this.maxLayers = MAX_LAYERS;
    this.layers = [];
    this.activeIndex = -1;

    const blankCanvas = document.createElement('canvas');
    blankCanvas.width = 1;
    blankCanvas.height = 1;
    const blankTex = new THREE.CanvasTexture(blankCanvas);
    blankTex.colorSpace = THREE.SRGBColorSpace;
    this._blankTex = blankTex;

    this.uniforms = {};
    for (let i = 0; i < MAX_LAYERS; i++) {
      this.uniforms[`uPImg${i}`] = { value: blankTex };
      this.uniforms[`uPHas${i}`] = { value: 0 };
      this.uniforms[`uPCenter${i}`] = { value: this.center.clone() };
      this.uniforms[`uPU${i}`] = { value: new THREE.Vector3(0, 1, 0) };
      this.uniforms[`uPT1${i}`] = { value: new THREE.Vector3(1, 0, 0) };
      this.uniforms[`uPT2${i}`] = { value: new THREE.Vector3(0, 0, 1) };
      this.uniforms[`uPR${i}`] = { value: this.R };
      this.uniforms[`uPSize${i}`] = { value: 1 };
      this.uniforms[`uPAspect${i}`] = { value: 1 };
      this.uniforms[`uPExtend${i}`] = { value: 0 };
      this.uniforms[`uPMapType${i}`] = { value: 0 };
    }

    this._sync();
  }

  get activeLayer() {
    if (this.activeIndex < 0 || this.activeIndex >= this.layers.length) return null;
    return this.layers[this.activeIndex];
  }

  get size() {
    return this.activeLayer ? this.activeLayer.size : 0.8;
  }

  get mode() {
    return this.activeLayer ? this.activeLayer.mode : 'clip';
  }

  get mapName() {
    return this.activeLayer ? this.activeLayer.mapName : 'balanced';
  }

  get u() {
    return this.activeLayer ? this.activeLayer.u : this.dirTop.clone();
  }

  _t2(layer) {
    return new THREE.Vector3().crossVectors(layer.u, layer.t1);
  }

  _renorm(layer) {
    layer.u.normalize();
    layer.t1.addScaledVector(layer.u, -layer.t1.dot(layer.u));
    if (layer.t1.lengthSq() < 1e-12) layer.t1.copy(perpendicular(layer.u));
    layer.t1.normalize();
  }

  _sync() {
    const U = this.uniforms;
    for (let i = 0; i < MAX_LAYERS; i++) {
      const layer = this.layers[i];
      if (layer && layer.texture) {
        U[`uPImg${i}`].value = layer.texture;
        U[`uPHas${i}`].value = 1;
        U[`uPCenter${i}`].value.copy(this.center);
        U[`uPU${i}`].value.copy(layer.u);
        U[`uPT1${i}`].value.copy(layer.t1);
        U[`uPT2${i}`].value.copy(this._t2(layer));
        U[`uPR${i}`].value = this.R;
        U[`uPSize${i}`].value = layer.size * 2 * this.R;
        U[`uPAspect${i}`].value = layer.aspect || 1;
        U[`uPExtend${i}`].value = layer.mode === 'extend' ? 1 : 0;
        U[`uPMapType${i}`].value = RADIAL[layer.mapName] ? RADIAL[layer.mapName].id : 0;
      } else {
        U[`uPImg${i}`].value = this._blankTex;
        U[`uPHas${i}`].value = 0;
      }
    }
  }

  _applyQuat(layer, q) {
    if (!layer || layer.locked) return;
    layer.u.applyQuaternion(q);
    layer.t1.applyQuaternion(q);
    this._renorm(layer);
    this._sync();
  }

  _rotateFrame(layer, axis, angle) {
    if (!layer || layer.locked) return;
    if (!Number.isFinite(angle) || Math.abs(angle) < 1e-9) return;
    if (axis.lengthSq() < 1e-18) return;
    this._applyQuat(layer, new THREE.Quaternion().setFromAxisAngle(axis.clone().normalize(), angle));
  }

  _placeLayerAt(layer, u, upHint) {
    if (!layer || layer.locked) return;
    layer.u.copy(u).normalize();
    const t2 = upHint.clone().addScaledVector(layer.u, -upHint.dot(layer.u));
    if (t2.lengthSq() < 1e-8) t2.copy(perpendicular(layer.u));
    t2.normalize();
    layer.t1.crossVectors(t2, layer.u).normalize();
    this._renorm(layer);
    this._sync();
  }

  addLayer(bitmap, name = 'Image') {
    if (this.layers.length >= MAX_LAYERS) {
      throw new Error(`Maximum of ${MAX_LAYERS} layers reached.`);
    }
    const texture = bitmapToTexture(bitmap);
    const layer = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      name,
      bitmap,
      texture,
      aspect: bitmap.width / (bitmap.height || 1),
      u: new THREE.Vector3(0, 1, 0),
      t1: new THREE.Vector3(1, 0, 0),
      size: 0.8,
      mode: 'clip',
      mapName: 'balanced',
      locked: false,
    };
    this._placeLayerAt(layer, this.dirTop, new THREE.Vector3(0, 0, 1));
    this.layers.push(layer);
    this.activeIndex = this.layers.length - 1;
    this._sync();
    return layer;
  }

  selectLayer(index) {
    if (index < 0 || index >= this.layers.length) return null;
    this.activeIndex = index;
    return this.activeLayer;
  }

  setLocked(locked, index = this.activeIndex) {
    const layer = this.layers[index];
    if (!layer) return;
    layer.locked = Boolean(locked);
  }

  toggleLock(index = this.activeIndex) {
    const layer = this.layers[index];
    if (!layer) return false;
    layer.locked = !layer.locked;
    return layer.locked;
  }

  moveLayer(fromIndex, toIndex) {
    if (
      fromIndex < 0 ||
      fromIndex >= this.layers.length ||
      toIndex < 0 ||
      toIndex >= this.layers.length ||
      fromIndex === toIndex
    ) {
      return;
    }
    const [moved] = this.layers.splice(fromIndex, 1);
    this.layers.splice(toIndex, 0, moved);
    if (this.activeIndex === fromIndex) {
      this.activeIndex = toIndex;
    } else if (fromIndex < this.activeIndex && toIndex >= this.activeIndex) {
      this.activeIndex -= 1;
    } else if (fromIndex > this.activeIndex && toIndex <= this.activeIndex) {
      this.activeIndex += 1;
    }
    this._sync();
  }

  removeLayer(index = this.activeIndex) {
    if (index < 0 || index >= this.layers.length) return;
    const [removed] = this.layers.splice(index, 1);
    if (removed && removed.texture) removed.texture.dispose();
    if (this.layers.length === 0) {
      this.activeIndex = -1;
    } else if (this.activeIndex >= this.layers.length) {
      this.activeIndex = this.layers.length - 1;
    }
    this._sync();
  }

  clearLayers() {
    for (const l of this.layers) {
      if (l && l.texture) l.texture.dispose();
    }
    this.layers = [];
    this.activeIndex = -1;
    this._sync();
  }

  dirFromPoint(p) {
    return p.clone().sub(this.center).normalize();
  }

  placeAt(u, upHint) {
    const layer = this.activeLayer;
    if (!layer || layer.locked) return;
    this._placeLayerAt(layer, u, upHint);
  }

  reset() {
    const layer = this.activeLayer;
    if (!layer || layer.locked) return;
    this._placeLayerAt(layer, this.dirTop, new THREE.Vector3(0, 0, 1));
    layer.size = 0.8;
    layer.mode = 'clip';
    layer.mapName = 'balanced';
    this._sync();
  }

  setImage(bitmap, name) {
    if (!this.activeLayer) {
      return this.addLayer(bitmap, name);
    }
    const layer = this.activeLayer;
    if (layer.locked) return layer;
    if (layer.texture) layer.texture.dispose();
    layer.bitmap = bitmap;
    layer.texture = bitmapToTexture(bitmap);
    layer.aspect = bitmap.width / (bitmap.height || 1);
    if (name) layer.name = name;
    this._sync();
    return layer;
  }

  setSize(size) {
    const layer = this.activeLayer;
    if (!layer || layer.locked) return;
    layer.size = clamp(size, MIN_SIZE, MAX_SIZE);
    this._sync();
  }

  setMode(mode) {
    const layer = this.activeLayer;
    if (!layer || layer.locked) return;
    layer.mode = mode === 'extend' ? 'extend' : 'clip';
    this._sync();
  }

  setMap(name) {
    const layer = this.activeLayer;
    if (!layer || layer.locked) return;
    layer.mapName = RADIAL[name] ? name : 'balanced';
    this._sync();
  }

  translate(d0, d1) {
    const layer = this.activeLayer;
    if (!layer || layer.locked) return;
    this._applyQuat(layer, new THREE.Quaternion().setFromUnitVectors(d0, d1));
  }

  twist(d, angle) {
    const layer = this.activeLayer;
    if (!layer || layer.locked) return;
    this._rotateFrame(layer, d, angle);
  }

  scaleAbout(d, factor) {
    const layer = this.activeLayer;
    if (!layer || layer.locked) return;
    const newSize = clamp(layer.size * factor, MIN_SIZE, MAX_SIZE);
    const r = newSize / layer.size;
    if (Math.abs(r - 1) < 1e-9) return;

    const theta = layer.u.angleTo(d);
    if (theta > 1e-5) {
      const f = RADIAL[layer.mapName];
      const thetaNew = clamp(f.inv(r * f.f(theta)), 0, Math.PI);
      const axis = new THREE.Vector3().crossVectors(layer.u, d);
      this._rotateFrame(layer, axis, theta - thetaNew);
    }
    layer.size = newSize;
    this._sync();
  }

  getParams() {
    const active = this.activeLayer || {
      u: this.dirTop,
      t1: new THREE.Vector3(1, 0, 0),
      size: 0.8,
      mode: 'clip',
      mapName: 'balanced',
    };
    return {
      v: 3,
      u: active.u.toArray().map(round5),
      t1: active.t1.toArray().map(round5),
      size: round5(active.size),
      mode: active.mode,
      map: active.mapName,
      activeIndex: this.activeIndex,
      layers: this.layers.map((l) => ({
        id: l.id,
        name: l.name,
        u: l.u.toArray().map(round5),
        t1: l.t1.toArray().map(round5),
        size: round5(l.size),
        mode: l.mode,
        map: l.mapName,
        locked: Boolean(l.locked),
      })),
    };
  }

  setParams(p) {
    if (!p) return;

    if (p.v === 3 && Array.isArray(p.layers) && p.layers.length > 0) {
      const fallbackLayer = this.layers[0];
      const fallbackBitmap = fallbackLayer ? fallbackLayer.bitmap : null;
      const nextLayers = [];

      for (let i = 0; i < Math.min(p.layers.length, MAX_LAYERS); i++) {
        const lp = p.layers[i];
        const prev = this.layers[i];
        const bitmap = (prev && prev.bitmap) || fallbackBitmap;
        if (!bitmap) continue;

        const reusePrevTex = Boolean(prev && prev.bitmap === bitmap && prev.texture);
        const layer = {
          id: lp.id || (prev && prev.id) || `layer-${i + 1}`,
          name: lp.name || (prev && prev.name) || `Image ${i + 1}`,
          bitmap,
          texture: reusePrevTex ? prev.texture : bitmapToTexture(bitmap),
          aspect: bitmap.width / (bitmap.height || 1),
          u: new THREE.Vector3().fromArray(Array.isArray(lp.u) ? lp.u : [0, 1, 0]),
          t1: new THREE.Vector3().fromArray(Array.isArray(lp.t1) ? lp.t1 : [1, 0, 0]),
          size: clamp(Number(lp.size) || 0.8, MIN_SIZE, MAX_SIZE),
          mode: lp.mode === 'extend' ? 'extend' : 'clip',
          mapName: RADIAL[lp.map] ? lp.map : 'balanced',
          locked: Boolean(lp.locked),
        };
        this._renorm(layer);
        nextLayers.push(layer);
      }

      if (nextLayers.length > 0) {
        for (const old of this.layers) {
          if (old && old.texture && !nextLayers.some((nl) => nl.texture === old.texture)) {
            old.texture.dispose();
          }
        }
        this.layers = nextLayers;
        this.activeIndex =
          typeof p.activeIndex === 'number' && p.activeIndex >= 0 && p.activeIndex < this.layers.length
            ? p.activeIndex
            : this.layers.length - 1;
        this._sync();
        return;
      }
    }

    if (p.v === 2 && this.activeLayer) {
      const layer = this.activeLayer;
      if (Array.isArray(p.u) && p.u.length === 3) layer.u.fromArray(p.u);
      if (Array.isArray(p.t1) && p.t1.length === 3) layer.t1.fromArray(p.t1);
      this._renorm(layer);
      layer.size = clamp(Number(p.size) || 0.8, MIN_SIZE, MAX_SIZE);
      layer.mode = p.mode === 'extend' ? 'extend' : 'clip';
      layer.mapName = RADIAL[p.map] ? p.map : 'balanced';
      this._sync();
      return;
    }

    if (this.activeLayer) {
      const layer = this.activeLayer;
      const az = THREE.MathUtils.degToRad(Number(p.azimuth) || 0);
      const el = THREE.MathUtils.degToRad(Number(p.elevation) || 0);
      const dir = new THREE.Vector3(
        Math.sin(az) * Math.cos(el),
        Math.sin(el),
        Math.cos(az) * Math.cos(el)
      );
      const fwd = dir.clone().negate();
      const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0)).normalize();
      const up = new THREE.Vector3().crossVectors(right, fwd).normalize();
      const u = dir
        .clone()
        .addScaledVector(right, Number(p.offsetX) || 0)
        .addScaledVector(up, Number(p.offsetY) || 0)
        .normalize();
      const rot = THREE.MathUtils.degToRad(Number(p.rotation) || 0);
      const upRot = up.clone().multiplyScalar(Math.cos(rot)).addScaledVector(right, -Math.sin(rot));

      layer.u.copy(u);
      const t2 = upRot.clone().addScaledVector(layer.u, -upRot.dot(layer.u));
      if (t2.lengthSq() < 1e-8) t2.copy(perpendicular(layer.u));
      t2.normalize();
      layer.t1.crossVectors(t2, layer.u).normalize();
      this._renorm(layer);
      layer.size = clamp(Number(p.scale) || 0.8, MIN_SIZE, MAX_SIZE);
      layer.mode = p.mode === 'extend' ? 'extend' : 'clip';
      layer.mapName = 'balanced';
      this._sync();
    }
  }

  apply(material) {
    const u = this.uniforms;
    material.map = null;
    material.color.set(0xffffff);

    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, u);

      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vPWorldPos;')
        .replace(
          '#include <project_vertex>',
          `#include <project_vertex>
           vPWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
        );

      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${FRAG_DECL}`)
        .replace('#include <map_fragment>', `#include <map_fragment>\n${FRAG_BODY}`);
    };
    material.customProgramCacheKey = () => `scalp-surface-decal-unrolled-${MAX_LAYERS}`;
    material.needsUpdate = true;
  }
}