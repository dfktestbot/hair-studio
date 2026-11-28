import * as THREE from 'three';

export class ScalpTexture {
  constructor(size = 2048) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.canvas.height = size;
    this.ctx = this.canvas.getContext('2d');

    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.flipY = false; // glTF UV convention
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 4;

    this.layer = null; // { image, x, y, scale, rot, mode }
    this.mirrorTile = null;
    this.render();
  }

  setImage(image) {
    this.layer = { image, x: 0.5, y: 0.5, scale: 0.5, rot: 0, mode: 'clip' };
    this.mirrorTile = null;
    this.render();
  }

  update(patch) {
    if (!this.layer) return;
    Object.assign(this.layer, patch);
    this.render();
  }

  // 2x2 tile with flipped copies, so a normal repeat pattern becomes a mirror
  getMirrorTile(img) {
    if (this.mirrorTile) return this.mirrorTile;
    const c = document.createElement('canvas');
    c.width = img.width * 2;
    c.height = img.height * 2;
    const t = c.getContext('2d');
    t.drawImage(img, 0, 0);
    t.save(); t.translate(c.width, 0); t.scale(-1, 1); t.drawImage(img, 0, 0); t.restore();
    t.save(); t.translate(0, c.height); t.scale(1, -1); t.drawImage(img, 0, 0); t.restore();
    t.save(); t.translate(c.width, c.height); t.scale(-1, -1); t.drawImage(img, 0, 0); t.restore();
    this.mirrorTile = c;
    return c;
  }

  render() {
    const { ctx, canvas } = this;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const L = this.layer;
    if (L) {
      const img = L.image;
      const iw = img.width, ih = img.height;
      const w = canvas.width * L.scale; // scale 1 = image width equals full UV width
      const h = w * (ih / iw);
      const BIG = canvas.width * 4;

      ctx.save();
      ctx.translate(L.x * canvas.width, L.y * canvas.height);
      ctx.rotate((L.rot * Math.PI) / 180);

      if (L.mode === 'extend') {
        // stretch the edge pixels outward
        ctx.drawImage(img, 0, 0, iw, 1, -w / 2, -h / 2 - BIG, w, BIG);        // top
        ctx.drawImage(img, 0, ih - 1, iw, 1, -w / 2, h / 2, w, BIG);          // bottom
        ctx.drawImage(img, 0, 0, 1, ih, -w / 2 - BIG, -h / 2, BIG, h);        // left
        ctx.drawImage(img, iw - 1, 0, 1, ih, w / 2, -h / 2, BIG, h);          // right
        ctx.drawImage(img, 0, 0, 1, 1, -w / 2 - BIG, -h / 2 - BIG, BIG, BIG); // corners
        ctx.drawImage(img, iw - 1, 0, 1, 1, w / 2, -h / 2 - BIG, BIG, BIG);
        ctx.drawImage(img, 0, ih - 1, 1, 1, -w / 2 - BIG, h / 2, BIG, BIG);
        ctx.drawImage(img, iw - 1, ih - 1, 1, 1, w / 2, h / 2, BIG, BIG);
        ctx.drawImage(img, -w / 2, -h / 2, w, h);
      } else if (L.mode === 'repeat' || L.mode === 'mirror') {
        const src = L.mode === 'mirror' ? this.getMirrorTile(img) : img;
        const tw = src.width, th = src.height;
        const pattern = ctx.createPattern(src, 'repeat');
        const k = L.mode === 'mirror' ? 0.5 : 1; // mirror tile is 2x2 images
        ctx.translate(-w / 2, -h / 2);
        ctx.scale((w / iw) * k, (h / ih) * k);
        ctx.fillStyle = pattern;
        ctx.fillRect(-1e5, -1e5, 2e5, 2e5);
      } else {
        // clip: just the image
        ctx.drawImage(img, -w / 2, -h / 2, w, h);
      }

      ctx.restore();
    }

    this.texture.needsUpdate = true;
  }

  applyTo(material, uvChannel = 0) {
    material.map = this.texture;
    material.color.set(0xffffff);
    this.texture.channel = uvChannel;
    material.needsUpdate = true;
  }
}