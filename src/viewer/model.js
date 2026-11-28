import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

export async function loadBust(url, scalpName = 'Scalp_Dye') {
  const gltf = await new GLTFLoader().loadAsync(url);
  let scalpMat = null;
  let scalpMesh = null;

  gltf.scene.traverse((obj) => {
    if (!obj.isMesh) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    const meshName = (obj.name || '').toLowerCase();
    const hasLashMat = mats.some((m) =>
      (m.name || '').toLowerCase().includes('lash')
    );

    if (meshName.includes('lash') || hasLashMat) {
      obj.visible = false;
    }

    mats.forEach((m) => {
      const matName = (m.name || '').toLowerCase();

      if (m.name === 'cornea' || m.name === 'lacrimal_fluid') {
        m.transparent = true;
        m.opacity = 0.08;
        m.depthWrite = false;
        m.needsUpdate = true;
      }

      if (matName.includes('lash') || meshName.includes('lash')) {
        m.visible = false;
      }

      if (m.name === scalpName) {
        scalpMat = m;
        scalpMesh = obj;
      }
    });
  });

  if (!scalpMat) {
    throw new Error(`Material "${scalpName}" not found in GLB`);
  }

  scalpMat.vertexColors = false;
  scalpMat.needsUpdate = true;

  return { scene: gltf.scene, scalpMat, scalpMesh };
}