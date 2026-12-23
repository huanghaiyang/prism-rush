import * as THREE from 'three';

const _c = new THREE.Color();

export function makeGlowTexture(kind = 'orb') {
  const size = 128;
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  if (kind === 'diamond') {
    ctx.clearRect(0, 0, size, size);
    const g = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.28, 'rgba(255,255,255,0.72)');
    g.addColorStop(0.55, 'rgba(255,255,255,0.16)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
    ctx.save();
    ctx.translate(size / 2, size / 2);
    ctx.rotate(Math.PI / 4);
    ctx.shadowColor = 'rgba(255,255,255,0.95)';
    ctx.shadowBlur = 15;
    ctx.fillStyle = 'rgba(255,255,255,0.96)';
    ctx.fillRect(-21, -21, 42, 42);
    ctx.shadowBlur = 0;
    ctx.fillStyle = 'rgba(255,255,255,1)';
    ctx.fillRect(-14, -14, 28, 28);
    ctx.restore();
  } else if (kind === 'star') {
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.22, 'rgba(255,255,255,0.85)');
    g.addColorStop(0.5, 'rgba(255,255,255,0.22)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
    ctx.save();
    ctx.translate(size / 2, size / 2);
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const r = i % 2 === 0 ? 48 : 10;
      ctx[i === 0 ? 'moveTo' : 'lineTo'](Math.cos(a) * r, Math.sin(a) * r);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  } else {
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.18, 'rgba(255,255,255,1)');
    g.addColorStop(0.36, 'rgba(255,255,255,0.72)');
    g.addColorStop(0.66, 'rgba(255,255,255,0.20)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  return tex;
}

/** 轻量级高亮粒子池：使用单个 THREE.Points + 自定义着色器承载数千粒子 */
export class Particles {
  constructor(scene, capacity = 7600) {
    this.capacity = capacity;
    this.list = [];
    this.positions = new Float32Array(capacity * 3);
    this.colors = new Float32Array(capacity * 3);
    this.sizes = new Float32Array(capacity);
    this.alphas = new Float32Array(capacity);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aColor', new THREE.BufferAttribute(this.colors, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.sizes, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.alphas, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setDrawRange(0, 0);
    this.geometry = geo;
    this.material = new THREE.ShaderMaterial({
      uniforms: { uScale: { value: 1.0 } },
      vertexShader: /* glsl */ `
        attribute vec3 aColor;
        attribute float aSize;
        attribute float aAlpha;
        uniform float uScale;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vColor = aColor;
          vAlpha = aAlpha;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = max(1.0, aSize * uScale);
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vec2 d = gl_PointCoord - 0.5;
          float r = length(d) * 2.0;
          float a = pow(max(0.0, 1.0 - r), 2.2);
          gl_FragColor = vec4(vColor * a * vAlpha, 1.0);
        }
      `,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(geo, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 80;
    scene.add(this.points);
  }

  setScale(pixelsPerUnit) {
    this.material.uniforms.uScale.value = pixelsPerUnit;
  }

  spawn(p) {
    if (this.list.length >= this.capacity) return;
    const c0 = p.c0 || p.color || [1, 1, 1];
    const c1 = p.c1 || p.color1 || c0;
    this.list.push({
      x: p.x, y: p.y, vx: p.vx || 0, vy: p.vy || 0,
      age: 0, life: p.life || 0.5, s0: p.size || 16, s1: p.sizeEnd ?? 0,
      c0, c1, drag: p.drag ?? 2.0, grav: p.grav || 0,
      alpha: p.alpha ?? 1, fadeIn: p.fadeIn || 0, bright: p.bright ?? 1.55,
    });
  }

  /** 在一点炸开一簇粒子 */
  burst(x, y, opts = {}) {
    const colors = opts.colors || ['#ffffff'];
    const count = opts.count ?? 12;
    const speedMin = opts.speedMin ?? 60;
    const speedMax = opts.speedMax ?? 380;
    const lifeMin = opts.lifeMin ?? 0.28;
    const lifeMax = opts.lifeMax ?? 0.7;
    const sizeMin = opts.sizeMin ?? 12;
    const sizeMax = opts.sizeMax ?? 28;
    const baseAngle = opts.angle;
    const spread = opts.spread ?? Math.PI * 2;
    for (let i = 0; i < count; i++) {
      const col = colors[(Math.random() * colors.length) | 0];
      _c.set(col);
      const bright = opts.bright ?? 1.65;
      const c0 = [_c.r * bright, _c.g * bright, _c.b * bright];
      const a = baseAngle !== undefined && spread < Math.PI * 2
        ? baseAngle + (Math.random() - 0.5) * spread
        : Math.random() * Math.PI * 2;
      const sp = speedMin + Math.random() * (speedMax - speedMin);
      const life = lifeMin + Math.random() * (lifeMax - lifeMin);
      this.spawn({
        x: x + (Math.random() - 0.5) * (opts.jitter ?? 0),
        y: y + (Math.random() - 0.5) * (opts.jitter ?? 0),
        vx: Math.cos(a) * sp + (opts.vx || 0),
        vy: Math.sin(a) * sp + (opts.vy || 0),
        life, size: sizeMin + Math.random() * (sizeMax - sizeMin),
        sizeEnd: opts.sizeEnd ?? 0, c0, c1: opts.c1 || [c0[0] * 0.35, c0[1] * 0.25, c0[2] * 0.4],
        drag: opts.drag ?? 2.2, grav: opts.grav || 0, bright,
      });
    }
  }

  update(dt) {
    const list = this.list;
    for (let i = list.length - 1; i >= 0; i--) {
      const p = list[i];
      p.age += dt;
      if (p.age >= p.life) {
        list[i] = list[list.length - 1];
        list.pop();
        continue;
      }
      const damp = Math.exp(-p.drag * dt);
      p.vx *= damp;
      p.vy = p.vy * damp + p.grav * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
    const n = list.length;
    for (let i = 0; i < n; i++) {
      const p = list[i];
      const k = p.age / p.life;
      const i3 = i * 3;
      this.positions[i3] = p.x;
      this.positions[i3 + 1] = p.y;
      this.positions[i3 + 2] = 0;
      const r = p.c0[0] + (p.c1[0] - p.c0[0]) * k;
      const g = p.c0[1] + (p.c1[1] - p.c0[1]) * k;
      const b = p.c0[2] + (p.c1[2] - p.c0[2]) * k;
      this.colors[i3] = r;
      this.colors[i3 + 1] = g;
      this.colors[i3 + 2] = b;
      this.sizes[i] = p.s0 + (p.s1 - p.s0) * k;
      const fadeIn = p.fadeIn > 0 ? Math.min(1, k / p.fadeIn) : 1;
      this.alphas[i] = Math.pow(1 - k, 0.75) * fadeIn * p.alpha;
    }
    this.geometry.setDrawRange(0, n);
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.aColor.needsUpdate = true;
    this.geometry.attributes.aSize.needsUpdate = true;
    this.geometry.attributes.aAlpha.needsUpdate = true;
  }

  clear() {
    this.list.length = 0;
    this.geometry.setDrawRange(0, 0);
  }
}

/** 冲击波光环池 */
export class Shockwaves {
  constructor(scene, count = 48) {
    this.items = [];
    const geo = new THREE.RingGeometry(0.9, 1.0, 96);
    for (let i = 0; i < count; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffffff, transparent: true, opacity: 0, depthTest: false, depthWrite: false,
        blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.visible = false;
      mesh.renderOrder = 55;
      scene.add(mesh);
      this.items.push({ mesh, mat, active: false, x: 0, y: 0, r0: 0, r1: 0, life: 0.5, age: 0, delay: 0, opacity: 0.9, ease: 3 });
    }
  }

  spawn(x, y, opts = {}) {
    const item = this.items.find((it) => !it.active);
    if (!item) return;
    item.active = true;
    item.x = x; item.y = y;
    item.r0 = opts.r0 ?? 20; item.r1 = opts.r1 ?? 140;
    item.life = opts.life ?? 0.45; item.age = 0; item.delay = opts.delay ?? 0;
    item.opacity = opts.opacity ?? 0.9; item.ease = opts.ease ?? 3;
    _c.set(opts.color || '#ffffff');
    const bright = opts.bright ?? 1.7;
    item.mat.color.setRGB(_c.r * bright, _c.g * bright, _c.b * bright);
    item.mesh.position.set(x, y, 0);
    item.mesh.scale.setScalar(item.r0);
    item.mesh.visible = false;
  }

  update(dt) {
    for (const it of this.items) {
      if (!it.active) continue;
      if (it.delay > 0) {
        it.delay -= dt;
        if (it.delay > 0) { it.mesh.visible = false; continue; }
      }
      it.age += dt;
      const k = it.age / it.life;
      if (k >= 1) {
        it.active = false;
        it.mesh.visible = false;
        continue;
      }
      const e = 1 - Math.pow(1 - k, it.ease);
      const r = it.r0 + (it.r1 - it.r0) * e;
      it.mesh.visible = true;
      it.mesh.position.set(it.x, it.y, 0);
      it.mesh.scale.setScalar(r);
      it.mat.opacity = it.opacity * Math.pow(1 - k, 1.5) * Math.min(1, k * 14);
    }
  }

  clear() {
    for (const it of this.items) {
      it.active = false;
      it.mesh.visible = false;
    }
  }
}

/** 激光/光柱池：每根光柱包含外层辉光与白色内核，沿 +X 延伸 */
export class BeamPool {
  constructor(scene, count = 14) {
    this.items = [];
    const geo = new THREE.PlaneGeometry(1, 1, 1, 1);
    geo.translate(0.5, 0, 0);
    for (let i = 0; i < count; i++) {
      const outerMat = new THREE.MeshBasicMaterial({
        color: 0xffffff, transparent: true, opacity: 0, depthTest: false, depthWrite: false,
        blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false,
      });
      const coreMat = new THREE.MeshBasicMaterial({
        color: 0xffffff, transparent: true, opacity: 0, depthTest: false, depthWrite: false,
        blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false,
      });
      const outer = new THREE.Mesh(geo, outerMat);
      const core = new THREE.Mesh(geo, coreMat);
      outer.renderOrder = 46;
      core.renderOrder = 47;
      outer.visible = false;
      core.visible = false;
      scene.add(outer, core);
      this.items.push({ outer, core, outerMat, coreMat, used: false });
    }
  }

  begin() {
    for (const it of this.items) it.used = false;
  }

  /** 在 begin() 与 end() 之间调用，设置一根光柱 */
  set(x, y, angle, length, width, color, opacity = 1, coreRatio = 0.32) {
    const it = this.items.find((b) => !b.used);
    if (!it) return;
    it.used = true;
    _c.set(color);
    const ox = x + Math.cos(angle) * 0, oy = y;
    it.outer.visible = true;
    it.core.visible = true;
    it.outer.position.set(ox, oy, 0);
    it.core.position.set(ox, oy, 0);
    it.outer.rotation.z = angle;
    it.core.rotation.z = angle;
    it.outer.scale.set(length, width, 1);
    it.core.scale.set(length, width * coreRatio, 1);
    it.outerMat.color.setRGB(_c.r * 2.0, _c.g * 2.0, _c.b * 2.0);
    it.outerMat.opacity = 0.55 * opacity;
    it.coreMat.color.setRGB(2.2, 2.2, 2.2);
    it.coreMat.opacity = 0.95 * opacity;
  }

  end() {
    for (const it of this.items) {
      if (!it.used) {
        it.outer.visible = false;
        it.core.visible = false;
      }
    }
  }
}