import * as THREE from 'three';

/*
  Surface decal engine.

  Instead of projecting the image from a camera (which stretches badly where the
  head turns away from the view), the image is wrapped around the head the way a
  map is wrapped around a globe. The head is approximated by a sphere fitted to
  the scalp. The design has a centre point on that sphere and an orientation, and
  every surface point is given flat coordinates from its angle and compass
  direction around that centre. Moving the design just slides that centre over
  the surface, so the design always has the least distortion exactly where it is.
*/

const MIN_SIZE = 0.05;
const MAX_SIZE = 3;

// How far (in sphere radii) a surface point at angle t from the design centre
// lands in the flat image, and the inverse of that.
const RADIAL = {
  // keeps distances along the surface true; the pattern squeezes sideways far from the centre
  balanced: { id: 0, f: (t) => t, inv: (r) => r },
  // keeps shapes (squares stay square) but the pattern shrinks far from the centre
  shapes: {
    id: 1,
    f: (t) => 2 * Math.tan(Math.min(t, 3.0) / 2),
    inv: (r) => 2 * Math.atan(r / 2),
  },
  // keeps the size of the pattern but shapes shear far from the centre
  size: {
    id: 2,
    f: (t) => 2 * Math.sin(t / 2),
    inv: (r) => 2 * Math.asin(Math.min(1, r / 2)),
  },
};

const FRAG_DECL = /* glsl */ `
  uniform sampler2D uPImg;
  uniform float uPHas;
  uniform vec3 uPCenter;
  uniform vec3 uPU;
  uniform vec3 uPT1;
  uniform vec3 uPT2;
  uniform float uPR;
  uniform float uPSize;
  uniform float uPAspect;
  uniform float uPExtend;
  uniform float uPMapType;
  varying vec3 vPWorldPos;

  float pRadial(float t) {
    if (uPMapType < 0.5) return t;
    if (uPMapType < 1.5) return 2.0 * tan(0.5 * min(t, 3.0));
    return 2.0 * sin(0.5 * t);
  }
`;

const FRAG_BODY = /* glsl */ `
  {
    vec3 pd = normalize(vPWorldPos - uPCenter);
    float pcos = dot(pd, uPU);
    float psin = length(cross(uPU, pd));
    float ptheta = atan(psin, pcos);
    vec2 pm = vec2(dot(pd, uPT1), dot(pd, uPT2));
    float plen = length(pm);
    vec2 pdir = plen > 1e-5 ? pm / plen : vec2(0.0);
    vec2 pq = pdir * pRadial(ptheta) * uPR;
    vec2 pext = uPAspect >= 1.0 ? vec2(1.0, 1.0 / uPAspect) : vec2(uPAspect, 1.0);
    vec2 piuv = pq / (uPSize * pext) + 0.5;
    vec4 ptex = texture2D(uPImg, clamp(piuv, 0.0, 1.0));
    float pin = (uPExtend > 0.5 ||
      (piuv.x >= 0.0 && piuv.x <= 1.0 && piuv.y >= 0.0 && piuv.y <= 1.0)) ? 1.0 : 0.0;
    diffuseColor.rgb = mix(diffuseColor.rgb, ptex.rgb, ptex.a * pin * uPHas);
  }
`;

function worldPoints(mesh) {
  const pos = mesh.geometry.attributes.position;
  const pts = [];
  for (let i = 0; i < pos.count; i++) {
    pts.push(new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld));
  }
  return pts;
}

// Least-squares sphere through the scalp points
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

  // |p|^2 = 2 c.p - k, solved with normal equations on centred, normalised points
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

    this.u = new THREE.Vector3(0, 1, 0); // design centre, as a direction from the head centre
    this.t1 = new THREE.Vector3(1, 0, 0); // design's "right" direction
    this.size = 0.8; // image width as a multiple of the sphere diameter
    this.mode = 'clip'; // 'clip' | 'extend'
    this.mapName = 'balanced'; // 'balanced' | 'shapes' | 'size'
    this.hasImage = false;
    this.texture = null;

    this.uniforms = {
      uPImg: { value: null },
      uPHas: { value: 0 },
      uPCenter: { value: this.center.clone() },
      uPU: { value: new THREE.Vector3() },
      uPT1: { value: new THREE.Vector3() },
      uPT2: { value: new THREE.Vector3() },
      uPR: { value: this.R },
      uPSize: { value: 1 },
      uPAspect: { value: 1 },
      uPExtend: { value: 0 },
      uPMapType: { value: 0 },
    };

    this.reset();
  }

  // ----- state helpers -----

  t2() {
    return new THREE.Vector3().crossVectors(this.u, this.t1);
  }

  _renorm() {
    this.u.normalize();
    this.t1.addScaledVector(this.u, -this.t1.dot(this.u));
    if (this.t1.lengthSq() < 1e-12) this.t1.copy(perpendicular(this.u));
    this.t1.normalize();
  }

  _sync() {
    const U = this.uniforms;
    U.uPU.value.copy(this.u);
    U.uPT1.value.copy(this.t1);
    U.uPT2.value.copy(this.t2());
    U.uPSize.value = this.size * 2 * this.R;
    U.uPExtend.value = this.mode === 'extend' ? 1 : 0;
    U.uPMapType.value = RADIAL[this.mapName].id;
    U.uPHas.value = this.hasImage ? 1 : 0;
  }

  _applyQuat(q) {
    this.u.applyQuaternion(q);
    this.t1.applyQuaternion(q);
    this._renorm();
    this._sync();
  }

  _rotateFrame(axis, angle) {
    if (!Number.isFinite(angle) || Math.abs(angle) < 1e-9) return;
    if (axis.lengthSq() < 1e-18) return;
    this._applyQuat(new THREE.Quaternion().setFromAxisAngle(axis.clone().normalize(), angle));
  }

  // ----- public API -----

  dirFromPoint(p) {
    return p.clone().sub(this.center).normalize();
  }

  // Put the design centre on direction `u`, with the image's up pointing toward `upHint`
  placeAt(u, upHint) {
    this.u.copy(u).normalize();
    const t2 = upHint.clone().addScaledVector(this.u, -upHint.dot(this.u));
    if (t2.lengthSq() < 1e-8) t2.copy(perpendicular(this.u));
    t2.normalize();
    this.t1.crossVectors(t2, this.u).normalize(); // t2 x u = t1
    this._renorm();
    this._sync();
  }

  reset() {
    // crown of the head, image top toward the forehead
    this.placeAt(this.dirTop, new THREE.Vector3(0, 0, 1));
  }

  setImage(bitmap) {
    const c = document.createElement('canvas');
    c.width = bitmap.width;
    c.height = bitmap.height;
    c.getContext('2d').drawImage(bitmap, 0, 0);

    if (this.texture) this.texture.dispose();
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    this.texture = tex;

    this.uniforms.uPImg.value = tex;
    this.uniforms.uPAspect.value = bitmap.width / bitmap.height;
    this.hasImage = true;
    this._sync();
  }

  setSize(size) {
    this.size = clamp(size, MIN_SIZE, MAX_SIZE);
    this._sync();
  }

  setMode(mode) {
    this.mode = mode === 'extend' ? 'extend' : 'clip';
    this._sync();
  }

  setMap(name) {
    this.mapName = RADIAL[name] ? name : 'balanced';
    this._sync();
  }

  // Slide the design so the surface point under direction d0 moves to d1
  translate(d0, d1) {
    this._applyQuat(new THREE.Quaternion().setFromUnitVectors(d0, d1));
  }

  // Rotate the design about the surface point in direction d (positive = counter-clockwise seen from outside)
  twist(d, angle) {
    this._rotateFrame(d, angle);
  }

  // Scale the design about the surface point in direction d, keeping the pixel under d in place
  scaleAbout(d, factor) {
    const newSize = clamp(this.size * factor, MIN_SIZE, MAX_SIZE);
    const r = newSize / this.size;
    if (Math.abs(r - 1) < 1e-9) return;

    const theta = this.u.angleTo(d);
    if (theta > 1e-5) {
      const f = RADIAL[this.mapName];
      // if the target would lie past the far side of the head, do the closest thing possible
      const thetaNew = clamp(f.inv(r * f.f(theta)), 0, Math.PI);
      const axis = new THREE.Vector3().crossVectors(this.u, d);
      this._rotateFrame(axis, theta - thetaNew);
    }
    this.size = newSize;
    this._sync();
  }

  // Flat image coordinates (image centre = 0, image edge = +/-0.5 along its long side) of surface direction d
  uv(d) {
    const theta = Math.atan2(new THREE.Vector3().crossVectors(this.u, d).length(), this.u.dot(d));
    const m = new THREE.Vector2(d.dot(this.t1), d.dot(this.t2()));
    const l = m.length();
    if (l > 1e-5) m.divideScalar(l);
    else m.set(0, 0);
    return m.multiplyScalar(RADIAL[this.mapName].f(theta) / (this.size * 2));
  }

  getParams() {
    return {
      v: 2,
      u: this.u.toArray().map(round5),
      t1: this.t1.toArray().map(round5),
      size: round5(this.size),
      mode: this.mode,
      map: this.mapName,
    };
  }

  setParams(p) {
    if (p && p.v === 2) {
      this.u.fromArray(p.u);
      this.t1.fromArray(p.t1);
      this._renorm();
      this.size = clamp(Number(p.size) || 0.8, MIN_SIZE, MAX_SIZE);
      this.mode = p.mode === 'extend' ? 'extend' : 'clip';
      this.mapName = RADIAL[p.map] ? p.map : 'balanced';
      this._sync();
      return;
    }

    // Older designs saved with the view-projection engine: approximate them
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

    this.placeAt(u, upRot);
    this.size = clamp(Number(p.scale) || 0.8, MIN_SIZE, MAX_SIZE);
    this.mode = p.mode === 'extend' ? 'extend' : 'clip';
    this.mapName = 'balanced';
    this._sync();
  }

  // Inject the decal into the scalp material's shader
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
    material.customProgramCacheKey = () => 'scalp-surface-decal';
    material.needsUpdate = true;
  }
}