import * as THREE from 'three';

const FRAG_DECL = /* glsl */ `
  uniform sampler2D uPMap;
  uniform float uPHas;
  uniform mat4 uPProj;
  uniform vec3 uPDir;
  uniform vec2 uPOffset;
  uniform float uPScale;
  uniform float uPRot;
  uniform float uPAspect;
  uniform float uPExtend;
  uniform float uPFade;
  uniform float uPThrough;
  varying vec3 vPWorldPos;
  varying vec3 vPWorldNormal;
`;

const FRAG_BODY = /* glsl */ `
  {
    // "through" = paint every surface inside the image footprint, like Blender
    float facing = dot(normalize(vPWorldNormal), -uPDir);
    float m = uPThrough > 0.5 ? 1.0 : smoothstep(0.0, uPFade, facing);

    vec4 clip = uPProj * vec4(vPWorldPos, 1.0);
    vec2 p = clip.xy / clip.w;

    p = (p - uPOffset) / uPScale;
    float c = cos(uPRot);
    float s = sin(uPRot);
    p = vec2(c * p.x + s * p.y, -s * p.x + c * p.y);

    vec2 ext = uPAspect >= 1.0 ? vec2(1.0, 1.0 / uPAspect) : vec2(uPAspect, 1.0);
    vec2 iuv = p / ext * 0.5 + 0.5;

    vec4 pc = texture2D(uPMap, clamp(iuv, 0.0, 1.0));
    float inside = (uPExtend > 0.5 ||
      (iuv.x >= 0.0 && iuv.x <= 1.0 && iuv.y >= 0.0 && iuv.y <= 1.0)) ? 1.0 : 0.0;

    diffuseColor.rgb = mix(diffuseColor.rgb, pc.rgb, pc.a * m * inside * uPHas);
  }
`;

export class LiveProjection {
  // first argument (renderer) is unused now, kept so main.js doesn't change
  constructor(_renderer, scalpMesh) {
    scalpMesh.updateWorldMatrix(true, false);
    const box = new THREE.Box3().setFromObject(scalpMesh);
    this.center = box.getCenter(new THREE.Vector3());
    this.radius = box.getBoundingSphere(new THREE.Sphere()).radius;

    const r = this.radius;
    this.projector = new THREE.OrthographicCamera(-r, r, r, -r, 0.001, r * 10);

    this.uniforms = {
      uPMap: { value: null },
      uPHas: { value: 0 },
      uPProj: { value: new THREE.Matrix4() },
      uPDir: { value: new THREE.Vector3(0, 0, -1) },
      uPOffset: { value: new THREE.Vector2() },
      uPScale: { value: 1 },
      uPRot: { value: 0 },
      uPAspect: { value: 1 },
      uPExtend: { value: 0 },
      uPFade: { value: 0.25 },
      uPThrough: { value: 1 },
    };

    this.imageTexture = null;
    this.params = {
      azimuth: 0,     // degrees around the head, 0 = front
      elevation: 60,  // degrees above the horizon, 89 = from the top
      offsetX: 0,
      offsetY: 0,
      scale: 1,
      rotation: 0,
      mode: 'clip',   // 'clip' or 'extend'
      fade: 0.25,
      through: true,  // project through the whole scalp, not only facing surfaces
    };

    this.update({});
  }

  setImage(bitmap) {
    const c = document.createElement('canvas');
    c.width = bitmap.width;
    c.height = bitmap.height;
    c.getContext('2d').drawImage(bitmap, 0, 0);

    if (this.imageTexture) this.imageTexture.dispose();
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    this.imageTexture = tex;

    this.uniforms.uPMap.value = tex;
    this.uniforms.uPAspect.value = bitmap.width / bitmap.height;
    this.uniforms.uPHas.value = 1;
  }

  update(patch) {
    Object.assign(this.params, patch);
    const p = this.params;
    const u = this.uniforms;
    const cam = this.projector;

    // Place the projector
    const az = THREE.MathUtils.degToRad(p.azimuth);
    const el = THREE.MathUtils.degToRad(Math.min(89, Math.max(-89, p.elevation)));
    const dir = new THREE.Vector3(
      Math.sin(az) * Math.cos(el),
      Math.sin(el),
      Math.cos(az) * Math.cos(el)
    );
    cam.position.copy(this.center).addScaledVector(dir, this.radius * 4);
    cam.up.set(0, 1, 0);
    cam.lookAt(this.center);
    cam.updateMatrixWorld(true);

    u.uPProj.value.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    u.uPDir.value.copy(this.center).sub(cam.position).normalize();
    u.uPOffset.value.set(p.offsetX, p.offsetY);
    u.uPScale.value = p.scale;
    u.uPRot.value = THREE.MathUtils.degToRad(p.rotation);
    u.uPExtend.value = p.mode === 'extend' ? 1 : 0;
    u.uPFade.value = p.fade;
    u.uPThrough.value = p.through ? 1 : 0;
  }

  // Match the projector to the direction the viewer camera is looking from.
  // Returns { azimuth, elevation } so the UI sliders can follow.
  setViewFromCamera(camera, target) {
    const dir = camera.position.clone().sub(target).normalize();
    const azimuth = THREE.MathUtils.radToDeg(Math.atan2(dir.x, dir.z));
    const elevation = THREE.MathUtils.radToDeg(
      Math.asin(THREE.MathUtils.clamp(dir.y, -1, 1))
    );
    this.update({ azimuth, elevation });
    return { azimuth, elevation };
  }

  // Inject the projection into the scalp material's shader
  applyTo(material) {
    const u = this.uniforms;
    material.map = null;
    material.color.set(0xffffff);

    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, u);

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          '#include <common>\nvarying vec3 vPWorldPos;\nvarying vec3 vPWorldNormal;'
        )
        .replace(
          '#include <project_vertex>',
          `#include <project_vertex>
           vPWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
           vPWorldNormal = normalize(mat3(modelMatrix) * objectNormal);`
        );

      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${FRAG_DECL}`)
        .replace('#include <map_fragment>', `#include <map_fragment>\n${FRAG_BODY}`);
    };
    material.customProgramCacheKey = () => 'scalp-live-projection';
    material.needsUpdate = true;
  }
}

// Alias so main.js keeps working unchanged
export { LiveProjection as ProjectionBaker };