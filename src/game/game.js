import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import {
  SCENES, DIFFICULTIES, WEAPONS, WORLD_H, BACKGROUND_FRAGMENT, BACKGROUND_VERTEX,
} from './scenes.js';
import { Particles, Shockwaves, BeamPool, makeGlowTexture } from './fx.js';
import { BOSS_PATTERNS, runBossPattern } from './patterns.js';
import { AudioEngine } from '../audio/engine.js';

const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const rand = (a, b) => a + Math.random() * (b - a);
const easeOutCubic = (t) => 1 - Math.pow(1 - clamp(t, 0, 1), 3);
const easeOutBack = (t) => {
  const c1 = 1.70158, c3 = c1 + 1, x = clamp(t, 0, 1) - 1;
  return 1 + c3 * x * x * x + c1 * x * x;
};
const angleDiff = (a, b) => {
  let d = (a - b) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d < -Math.PI) d += TAU;
  return d;
};
const dist2 = (ax, ay, bx, by) => {
  const dx = ax - bx, dy = ay - by;
  return dx * dx + dy * dy;
};

function hdrColor(hex, mult = 1) {
  return new THREE.Color(hex).multiplyScalar(mult);
}

/** 生成一条沿折线加粗的“霓虹灯带”几何体，比 Line 更粗、可参与泛光 */
function ribbonGeometry(points, width = 2.4, closed = true) {
  const pos = [];
  const idx = [];
  const n = points.length;
  const segs = closed ? n : n - 1;
  let vi = 0;
  for (let s = 0; s < segs; s++) {
    const a = points[s], b = points[(s + 1) % n];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-5) continue;
    const nx = (-dy / len) * width * 0.5, ny = (dx / len) * width * 0.5;
    pos.push(
      a[0] + nx, a[1] + ny, 0, a[0] - nx, a[1] - ny, 0,
      b[0] + nx, b[1] + ny, 0, b[0] - nx, b[1] - ny, 0,
    );
    idx.push(vi, vi + 1, vi + 2, vi + 2, vi + 1, vi + 3);
    vi += 4;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  return geo;
}

// 血量已整体减半（相对初版）：敌方（小怪 + 精英）血量全部 -50%
const ENEMY_TYPES = {
  drifter: { r: 20, hp: 12, score: 120, speed: 152, colorKey: 'enemy' },
  orbiter: { r: 25, hp: 22, score: 200, speed: 96, colorKey: 'bullet2' },
  weaver: { r: 19, hp: 14, score: 150, speed: 172, colorKey: 'enemy' },
  splitter: { r: 29, hp: 31, score: 260, speed: 100, colorKey: 'accent' },
  mite: { r: 13, hp: 5.5, score: 55, speed: 252, colorKey: 'enemy' },
  charger: { r: 23, hp: 17, score: 180, speed: 190, colorKey: 'secondary' },
  elite: { r: 39, hp: 67.5, score: 650, speed: 90, colorKey: 'gold' },
};

const WAVE_SEQUENCES = [
  ['pincer', 'orbRing', 'weavers', 'chargers', 'crossfire', 'elitePack'],
  ['swarm', 'pincer', 'elitePack', 'orbRing', 'chargers', 'crossfire'],
  ['chargers', 'crossfire', 'swarm', 'pincer', 'elitePack', 'orbRing'],
  ['weavers', 'elitePack', 'orbRing', 'swarm', 'crossfire', 'chargers'],
];

export class PrismGame {
  constructor(canvas, input, callbacks = {}) {
    this.canvas = canvas;
    this.input = input;
    this.callbacks = callbacks;
    this.H = WORLD_H;
    this.W = WORLD_H * 1.6;
    this.audio = new AudioEngine(callbacks.settings || {});
    this.state = 'attract';
    this.paused = false;
    this.sceneIndex = 0;
    this.scene = SCENES[0];
    this.diff = DIFFICULTIES[1];
    this.mode = 'tour';
    this.player = null;
    this.boss = null;
    this.runConfig = null;
    this.debugGod = false;
    this.quality = 'high';
    // 光强度：1 = 默认；设置面板 40%～160%（0.4 ～ 1.6），实时联动亮度增益与泛光
    this.lightGain = 1;
    this.bloomBase = 0.92;
    this.bloomRadius = 0.62;
    this.timeScale = 1;
    this.runClock = 0;
    this.stageT = 0;
    this.stageIntroT = 0;
    this.visualT = 0;
    this.visPulse = 0;
    this.visEnergy = 0.3;
    this.energySmooth = 0;
    this.flash = 0;
    this.hurtFlash = 0;
    this.shake = 0;
    this.bossGlow = 0;
    this.combo = 0;
    this.comboT = 0;
    this.nextId = 1;
    this.lastAim = 'mouse';
    this.player = null;
    this.boss = null;
    this.enemies = [];
    this.enemyBullets = [];
    this.playerBullets = [];
    this.pickups = [];
    this.zones = [];
    this.pendingSpawns = [];
    this.telegraphs = [];
    this.activeBeams = [];
    this.beat = { beat: 0, phase: 0, pulse: 0, barPhase: 0, beatInBar: 0, bpm: 120, beatDur: 0.5 };
    this.runStats = this.emptyStats();
    this._initRenderer();
    this._initScene();
    this.resize();
    this.buildPlayerGroup();
    this.setAttract(0);
  }

  emptyStats() {
    return { score: 0, kills: 0, grazes: 0, maxCombo: 0, hits: 0, shots: 0, hitsShot: 0, time: 0, stages: 0 };
  }

  // ══════════════════════ 初始化与渲染 ══════════════════════
  _initRenderer() {
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas, antialias: true, powerPreference: 'high-performance',
      alpha: false, stencil: false,
    });
    this.dpr = Math.min(window.devicePixelRatio || 1, 1.75);
    this.renderer.setPixelRatio(this.dpr);
    this.renderer.setClearColor(0x04050e, 1);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.camera = new THREE.OrthographicCamera(-this.W / 2, this.W / 2, this.H / 2, -this.H / 2, 0.1, 2200);
    this.camera.position.set(0, 0, 500);
    this.camera.lookAt(0, 0, 0);
    this.scene3 = new THREE.Scene();
    this.composer = new EffectComposer(this.renderer);
    this.renderPass = new RenderPass(this.scene3, this.camera);
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), 0.92, 0.62, 0.58);
    this.outputPass = new OutputPass();
    // 光强度通道：放在色彩/色调映射输出之后，对整帧做曝光增益（超 1 时带柔和高光压缩，避免死白）
    this.lightPass = new ShaderPass({
      uniforms: { tDiffuse: { value: null }, uGain: { value: 1.0 } },
      vertexShader: /* glsl */`
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */`
        uniform sampler2D tDiffuse;
        uniform float uGain;
        varying vec2 vUv;
        void main() {
          vec4 c = texture2D(tDiffuse, vUv);
          vec3 col = c.rgb * uGain;
          col = col / (1.0 + max(col - 0.85, 0.0) * 0.55);
          gl_FragColor = vec4(col, c.a);
        }`,
    });
    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(this.outputPass);
    this.composer.addPass(this.lightPass);
  }

  /** 调节光强度：gain = 1 为默认；0.4（40%）～ 1.6（160%）。立即生效（暂停画面同样实时刷新）。 */
  setLight(gain) {
    const g = Number(gain);
    this.lightGain = clamp(Number.isFinite(g) && g > 0 ? g : 1, 0.4, 1.6);
    this._applyLight();
  }

  _applyLight() {
    const g = this.lightGain ?? 1;
    if (this.bloomPass) {
      const base = this.bloomBase ?? 0.92;
      this.bloomPass.strength = base * g;
      this.bloomPass.radius = this.bloomRadius ?? 0.62;
      this.bloomPass.threshold = clamp(0.58 - (g - 1) * 0.22, 0.3, 0.95);
    }
    // 曝光：g=1 → 1.0；40% → 0.77；160% → 1.23（再叠加泛光增强，亮部更辉煌）
    if (this.lightPass) this.lightPass.uniforms.uGain.value = 0.62 + 0.38 * g;
  }

  _initScene() {
    const s = this.scene3;
    this.tex = { orb: makeGlowTexture('orb'), diamond: makeGlowTexture('diamond'), star: makeGlowTexture('star') };
    // 背景着色器
    this.bgMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 }, uBeat: { value: 0 }, uEnergy: { value: 0.3 }, uMode: { value: 0 },
        uAspect: { value: 1.6 }, uBoss: { value: 0 }, uHurt: { value: 0 }, uFlash: { value: 0 }, uWarp: { value: 0 },
      },
      vertexShader: BACKGROUND_VERTEX, fragmentShader: BACKGROUND_FRAGMENT,
      depthTest: false, depthWrite: false, toneMapped: false,
    });
    this.bgMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.bgMat);
    this.bgMesh.position.set(0, 0, -720);
    this.bgMesh.renderOrder = -1000;
    this.bgMesh.frustumCulled = false;
    s.add(this.bgMesh);

    // 地面装饰层
    this.groundGroup = new THREE.Group();
    s.add(this.groundGroup);
    this.groundSpinners = [];

    // 粒子、冲击波、光柱
    this.particles = new Particles(s, 8000);
    this.shockwaves = new Shockwaves(s, 56);
    this.beamPool = new BeamPool(s, 16);
    // 首领预警区
    this.zoneGroup = new THREE.Group();
    s.add(this.zoneGroup);

    // 子弹实例池
    this.poolPB = this.makeBulletPool(this.tex.orb, 460, 42);
    this.poolEBOrb = this.makeBulletPool(this.tex.orb, 1500, 44);
    this.poolEBDia = this.makeBulletPool(this.tex.diamond, 800, 44);

    // 蓄力冲锋预警线池
    for (let i = 0; i < 12; i++) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0], 3));
      const mat = new THREE.LineBasicMaterial({ color: hdrColor('#ff5a7a', 2.2), transparent: true, opacity: 0, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false });
      const line = new THREE.Line(geo, mat);
      line.visible = false;
      line.renderOrder = 45;
      line.frustumCulled = false;
      s.add(line);
      this.telegraphs.push(line);
    }
    this.tgUsed = 0;

    // 场景中的各类分组
    this.enemyGroup = new THREE.Group();
    this.pickupGroup = new THREE.Group();
    this.attractGroup = new THREE.Group();
    this.bossGroup = new THREE.Group();
    this.reticleGroup = new THREE.Group();
    s.add(this.enemyGroup, this.pickupGroup, this.attractGroup, this.bossGroup, this.reticleGroup);
    this.buildReticle();

    // 实体（3D）建模光照：只作用于首领的实体材质（MeshStandardMaterial），2D 霓虹元素为 MeshBasicMaterial 不受影响
    this.lights = new THREE.Group();
    this.ambLight = new THREE.AmbientLight(0x9fb4ff, 0.42);
    this.keyLight = new THREE.DirectionalLight(0xffffff, 1.15);
    this.keyLight.position.set(-0.55, 0.78, 1.2);
    this.rimLight = new THREE.DirectionalLight(0xff46d8, 0.9);
    this.rimLight.position.set(0.9, -0.45, 0.55);
    this.fillLight = new THREE.DirectionalLight(0x35f4ff, 0.55);
    this.fillLight.position.set(0.15, 0.1, 1.0);
    this.lights.add(this.ambLight, this.keyLight, this.rimLight, this.fillLight);
    s.add(this.lights);
    this._tintLights(SCENES[0]);

    this._mat4 = new THREE.Matrix4();
    this._quat = new THREE.Quaternion();
    this._pos = new THREE.Vector3();
    this._scl = new THREE.Vector3();
    this._col = new THREE.Color();
    this._zAxis = new THREE.Vector3(0, 0, 1);
  }

  makeBulletPool(tex, capacity, renderOrder) {
    const geo = new THREE.PlaneGeometry(1, 1);
    const mat = new THREE.MeshBasicMaterial({
      map: tex, color: 0xffffff, transparent: true, opacity: 1,
      depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
    });
    const mesh = new THREE.InstancedMesh(geo, mat, capacity);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.renderOrder = renderOrder;
    mesh.count = 0;
    const white = new THREE.Color(1, 1, 1);
    for (let i = 0; i < capacity; i++) mesh.setColorAt(i, white);
    if (mesh.instanceColor) mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.scene3.add(mesh);
    return mesh;
  }

  buildReticle() {
    const g = this.reticleGroup;
    g.clear();
    const c = '#ffffff';
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(15, 18, 40, 1, 0.18, 1.0),
      new THREE.MeshBasicMaterial({ color: hdrColor(c, 2.0), transparent: true, opacity: 0.95, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }),
    );
    const ring2 = new THREE.Mesh(
      new THREE.RingGeometry(15, 18, 40, 1, Math.PI + 0.18, 1.0),
      new THREE.MeshBasicMaterial({ color: hdrColor(c, 2.0), transparent: true, opacity: 0.95, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }),
    );
    const dot = new THREE.Mesh(
      new THREE.CircleGeometry(3.2, 16),
      new THREE.MeshBasicMaterial({ color: hdrColor(c, 2.4), transparent: true, opacity: 1, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }),
    );
    this.reticleMats = [ring.material, ring2.material, dot.material];
    ring.renderOrder = ring2.renderOrder = dot.renderOrder = 75;
    g.add(ring, ring2, dot);
    g.visible = false;
  }

  applyQuality(q) {
    this.quality = q === 'low' || q === 'mid' ? q : 'high';
    this.bloomBase = this.quality === 'high' ? 0.92 : this.quality === 'mid' ? 0.74 : 0.45;
    this.bloomRadius = this.quality === 'high' ? 0.62 : 0.5;
    this._applyLight();
    this.resize();
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.viewW = w; this.viewH = h;
    const cap = this.quality === 'low' ? 1 : this.quality === 'mid' ? 1.3 : 1.75;
    this.dpr = Math.min(window.devicePixelRatio || 1, cap);
    if (this.quality === 'low') this.dpr = Math.min(this.dpr, 1) * 0.85;
    this.renderer.setPixelRatio(this.dpr);
    this.renderer.setSize(w, h, false);
    this.composer.setPixelRatio(this.dpr);
    this.composer.setSize(w, h);
    const aspect = w / Math.max(1, h);
    this.W = this.H * aspect;
    this.camera.left = -this.W / 2; this.camera.right = this.W / 2;
    this.camera.top = this.H / 2; this.camera.bottom = -this.H / 2;
    this.camera.updateProjectionMatrix();
    this.bgMesh.scale.set(this.W * 1.22, this.H * 1.24, 1);
    this.particles.setScale((h * this.dpr) / this.H);
    this.bloomPass.setSize(w, h);
    if (this.player) {
      this.player.x = clamp(this.player.x, -this.W / 2 + 32, this.W / 2 - 32);
      this.player.y = clamp(this.player.y, -this.H / 2 + 32, this.H / 2 - 32);
    }
    if (this.state === 'attract') {
      this.buildAttract();
    }
    if (this.groundGroup.children.length) this.buildGround();
  }

  disposeGroup(group) {
    const kids = [...group.children];
    for (const k of kids) {
      k.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) {
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          for (const m of mats) m.dispose();
        }
      });
      group.remove(k);
    }
  }

  // ══════════════════════ 通用绘制助手 ══════════════════════
  makeGlowSprite(hex, size, opacity = 0.6, tex = this.tex.orb, mult = 1.5) {
    const mat = new THREE.SpriteMaterial({
      map: tex, color: hdrColor(hex, mult), transparent: true, opacity,
      depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
    });
    const sp = new THREE.Sprite(mat);
    sp.scale.set(size, size, 1);
    return sp;
  }

  neonShape(points, fill, stroke, opts = {}) {
    const g = new THREE.Group();
    const w = opts.outlineWidth ?? 2.2;
    if (fill) {
      const shape = new THREE.Shape();
      points.forEach(([x, y], i) => (i ? shape.lineTo(x, y) : shape.moveTo(x, y)));
      shape.closePath();
      const geo = new THREE.ShapeGeometry(shape);
      const mat = new THREE.MeshBasicMaterial({
        color: hdrColor(fill, opts.fillMult ?? 1), transparent: true, opacity: opts.fillOpacity ?? 0.9,
        depthTest: false, depthWrite: false, side: THREE.DoubleSide,
        blending: opts.additiveFill ? THREE.AdditiveBlending : THREE.NormalBlending, toneMapped: false,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.renderOrder = opts.renderOrder ?? 10;
      g.add(mesh);
    }
    if (stroke) {
      const geo = ribbonGeometry(points, w, true);
      const mat = new THREE.MeshBasicMaterial({
        color: hdrColor(stroke, opts.outlineMult ?? 2.2), transparent: true, opacity: opts.outlineOpacity ?? 1,
        depthTest: false, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, toneMapped: false,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.renderOrder = (opts.renderOrder ?? 10) + 1;
      g.add(mesh);
    }
    return g;
  }

  makeRingMesh(rIn, rOut, hex, opacity, mult = 1.8, thetaStart = 0, thetaLength = TAU, segs = 96) {
    const geo = new THREE.RingGeometry(rIn, rOut, segs, 1, thetaStart, thetaLength);
    const mat = new THREE.MeshBasicMaterial({
      color: hdrColor(hex, mult), transparent: true, opacity, depthTest: false, depthWrite: false,
      side: THREE.DoubleSide, blending: THREE.AdditiveBlending, toneMapped: false,
    });
    return new THREE.Mesh(geo, mat);
  }

  // ══════════════════════ 实体（3D）建模辅助 ══════════════════════
  /** 场景灯光配色：主光白色，轮廓光取场景副色，补光取场景主色 */
  _tintLights(scene) {
    if (!this.rimLight || !scene) return;
    const pal = scene.colors || {};
    this.rimLight.color.set(pal.secondary || '#ff46d8');
    this.fillLight.color.set(pal.primary || '#35f4ff');
  }

  /** 实体金属/晶体材质：受光照影响的 MeshStandardMaterial（flatShading 用于切面体积感）
   *  场景没有环境贴图，金属度过高会只剩高光、本体发黑，因此统一压到 ≤0.55，让漫反射底色与轮廓光都能读出来 */
  solidMat(hex, opts = {}) {
    const m = new THREE.MeshStandardMaterial({
      color: new THREE.Color(hex),
      metalness: clamp((opts.metalness ?? 0.6) * 0.58, 0, 0.55),
      roughness: clamp(opts.roughness ?? 0.34, 0.14, 0.9),
      flatShading: opts.flat ?? true,
      emissive: new THREE.Color(opts.emissive ?? '#000000'),
      emissiveIntensity: opts.emissiveIntensity ?? 1,
    });
    return m;
  }

  /** 高亮自发光实体材质：颜色乘以倍数进入 HDR（配合泛光），仍是有体积的实体几何 */
  glowSolidMat(hex, mult = 2.2, opts = {}) {
    return new THREE.MeshStandardMaterial({
      color: new THREE.Color('#05060e'),
      metalness: 0.1,
      roughness: 0.45,
      flatShading: opts.flat ?? false,
      emissive: hdrColor(hex, mult),
      emissiveIntensity: 1,
    });
  }

  /** 快捷创建实体网格 */
  solidMesh(geo, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.rotation.set(rx, ry, rz);
    return m;
  }

  // ══════════════════════ 场景切换与背景 ══════════════════════
  loadScene(idx) {
    this.sceneIndex = idx;
    this.scene = SCENES[idx];
    this.bgMat.uniforms.uMode.value = this.scene.mode;
    this._tintLights(this.scene);
    this.buildGround();
    // 为当前场景重建玩家配色
    if (this.playerGroup) {
      this.scene3.remove(this.playerGroup);
      this.disposeGroup(this.playerGroup);
    }
    this.buildPlayerGroup();
    if (this.player) this.player.group = this.player.group || this.playerGroup;
    if (this.state === 'attract') this.buildAttract();
  }

  buildGround() {
    this.disposeGroup(this.groundGroup);
    this.groundSpinners = [];
    this.groundMats = [];
    const pal = this.scene.colors;
    const W = this.W, H = this.H;
    const g = this.groundGroup;

    // 竞技场边框
    const frame = [[-W / 2 + 12, -H / 2 + 12], [W / 2 - 12, -H / 2 + 12], [W / 2 - 12, H / 2 - 12], [-W / 2 + 12, H / 2 - 12]];
    const frameMesh = new THREE.Mesh(ribbonGeometry(frame, 3.0, true), new THREE.MeshBasicMaterial({
      color: hdrColor(pal.primary, 1.7), transparent: true, opacity: 0.38, depthTest: false, depthWrite: false,
      blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false,
    }));
    frameMesh.renderOrder = -30;
    g.add(frameMesh);
    this.groundMats.push({ mat: frameMesh.material, base: 0.34 });
    // 四角括弧
    const bl = 70;
    const corners = [
      [[-W / 2 + 12, -H / 2 + 12 + bl], [-W / 2 + 12, -H / 2 + 12], [-W / 2 + 12 + bl, -H / 2 + 12]],
      [[W / 2 - 12 - bl, -H / 2 + 12], [W / 2 - 12, -H / 2 + 12], [W / 2 - 12, -H / 2 + 12 + bl]],
      [[W / 2 - 12, H / 2 - 12 - bl], [W / 2 - 12, H / 2 - 12], [W / 2 - 12 - bl, H / 2 - 12]],
      [[-W / 2 + 12 + bl, H / 2 - 12], [-W / 2 + 12, H / 2 - 12], [-W / 2 + 12, H / 2 - 12 - bl]],
    ];
    for (const pts of corners) {
      const m = new THREE.Mesh(ribbonGeometry(pts, 4.2, false), new THREE.MeshBasicMaterial({
        color: hdrColor(pal.secondary, 2.1), transparent: true, opacity: 0.7, depthTest: false, depthWrite: false,
        blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false,
      }));
      m.renderOrder = -29;
      g.add(m);
    }

    // 中央法阵 A：旋转圆环与弧段
    const sa = new THREE.Group();
    sa.position.z = -40;
    const mk = (mesh, base) => {
      mesh.renderOrder = -25;
      sa.add(mesh);
      this.groundMats.push({ mat: mesh.material, base });
      return mesh;
    };
    mk(this.makeRingMesh(295, 299, pal.primary, 0.2, 1.7), 0.2);
    mk(this.makeRingMesh(180, 183, pal.accent, 0.17, 1.6), 0.17);
    for (let i = 0; i < 4; i++) {
      const arc = this.makeRingMesh(338, 345, i % 2 ? pal.secondary : pal.primary, 0.28, 2.0, i * (TAU / 4) + 0.14, 0.92, 48);
      mk(arc, 0.28);
    }
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * TAU;
      const tick = new THREE.Mesh(ribbonGeometry([[Math.cos(a) * 310, Math.sin(a) * 310], [Math.cos(a) * 328, Math.sin(a) * 328]], 2.2, false), new THREE.MeshBasicMaterial({
        color: hdrColor(pal.primary, 1.8), transparent: true, opacity: 0.3, depthTest: false, depthWrite: false,
        blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false,
      }));
      tick.renderOrder = -24;
      sa.add(tick);
      this.groundMats.push({ mat: tick.material, base: 0.3 });
    }
    g.add(sa);
    this.groundSpinners.push({ obj: sa, speed: 0.07 });

    // 中央法阵 B：反向旋转的菱形与十字线
    const sb = new THREE.Group();
    sb.position.z = -39;
    const R = 252;
    const dia = [[R, 0], [0, R], [-R, 0], [0, -R]];
    const diaMesh = new THREE.Mesh(ribbonGeometry(dia, 2.4, true), new THREE.MeshBasicMaterial({
      color: hdrColor(pal.secondary, 1.9), transparent: true, opacity: 0.24, depthTest: false, depthWrite: false,
      blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false,
    }));
    diaMesh.renderOrder = -24;
    sb.add(diaMesh);
    this.groundMats.push({ mat: diaMesh.material, base: 0.24 });
    for (let i = 0; i < 4; i++) {
      const a = i * (TAU / 4);
      const ln = new THREE.Mesh(ribbonGeometry([[Math.cos(a) * 188, Math.sin(a) * 188], [Math.cos(a) * 256, Math.sin(a) * 256]], 1.6, false), new THREE.MeshBasicMaterial({
        color: hdrColor(pal.accent, 1.8), transparent: true, opacity: 0.22, depthTest: false, depthWrite: false,
        blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false,
      }));
      ln.renderOrder = -23;
      sb.add(ln);
      this.groundMats.push({ mat: ln.material, base: 0.22 });
    }
    g.add(sb);
    this.groundSpinners.push({ obj: sb, speed: -0.11 });
    this.groundSigilScale = [sa, sb];
  }

  buildAttract() {
    this.disposeGroup(this.attractGroup);
    if (!this.scene) return;
    const pal = this.scene.colors;
    const g = this.attractGroup;
    g.visible = true;
    this.attractCenter = new THREE.Group();
    const cx = this.W * 0.085, cy = 8;
    this.attractCenter.position.set(cx, cy, -5);
    g.add(this.attractCenter);
    const R = 225;
    const root = this.attractCenter;
    root.add(this.makeGlowSprite(pal.primary, R * 2.7, 0.075, this.tex.orb, 1.2));
    root.add(this.makeGlowSprite(pal.secondary, R * 1.9, 0.05, this.tex.orb, 1.2));
    const orbitOuter = new THREE.Group();
    const orbitInner = new THREE.Group();
    const prismA = new THREE.Group();
    const prismB = new THREE.Group();
    root.add(orbitOuter, orbitInner, prismA, prismB);

    const ring1 = this.makeRingMesh(R * 0.96, R * 0.975, pal.primary, 0.55, 2.0);
    const ring2 = this.makeRingMesh(R * 1.12, R * 1.135, pal.secondary, 0.40, 1.9, 0.2, 1.4, 64);
    const ring3 = this.makeRingMesh(R * 1.12, R * 1.135, pal.secondary, 0.40, 1.9, Math.PI + 0.2, 1.4, 64);
    const ring4 = this.makeRingMesh(R * 0.6, R * 0.618, pal.accent, 0.5, 1.8, 0.5, 2.1, 64);
    const ring5 = this.makeRingMesh(R * 0.6, R * 0.618, pal.accent, 0.5, 1.8, Math.PI + 0.5, 2.1, 64);
    ring1.renderOrder = ring2.renderOrder = ring3.renderOrder = ring4.renderOrder = ring5.renderOrder = 2;
    orbitOuter.add(ring1, ring2, ring3);
    orbitInner.add(ring4, ring5);

    // 轨道上的菱形晶片
    const orbits = [];
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * TAU;
      const rad = R * (i % 2 ? 1.27 : 1.06);
      const shard = this.neonShape([[26, 0], [0, 13], [-26, 0], [0, -13]], [pal.primary, pal.secondary, pal.gold][i % 3], '#ffffff', {
        fillMult: 0.85, fillOpacity: 0.66, outlineWidth: 2.2, outlineMult: 2.2, additiveFill: true, renderOrder: 3,
      });
      shard.position.set(Math.cos(a) * rad, Math.sin(a) * rad, 0);
      shard.rotation.z = a + Math.PI / 2;
      shard.userData.phase = a;
      shard.userData.rad = rad;
      root.add(shard);
      orbits.push(shard);
    }
    this.attractOrbits = orbits;

    // 双层三角棱镜
    const triPts = (rad, rot) => [0, 1, 2].map((i) => {
      const a = rot + (i * TAU) / 3;
      return [Math.cos(a) * rad, Math.sin(a) * rad];
    });
    const triA = this.neonShape(triPts(R * 0.72, -Math.PI / 2), pal.primary, pal.primary, { fillMult: 0.85, fillOpacity: 0.07, additiveFill: true, outlineWidth: 4.0, outlineMult: 2.0 });
    const triB = this.neonShape(triPts(R * 0.72, Math.PI / 2), pal.secondary, pal.secondary, { fillMult: 0.85, fillOpacity: 0.06, additiveFill: true, outlineWidth: 4.0, outlineMult: 1.9 });
    const triC = this.neonShape(triPts(R * 0.38, Math.PI / 6), pal.accent, '#ffffff', { fillMult: 0.9, fillOpacity: 0.08, additiveFill: true, outlineWidth: 2.4, outlineMult: 1.9 });
    prismA.add(triC);
    prismB.add(triA, triB);
    this.attractPrismA = prismA;
    this.attractPrismB = prismB;
    this.attractRingA = orbitOuter;
    this.attractRingB = orbitInner;
    root.add(this.makeGlowSprite('#ffffff', R * 0.32, 0.11, this.tex.star, 1.15));
    g.traverse((o) => { if (o.isMesh || o.isSprite) o.renderOrder = (o.renderOrder ?? 0) + 1; });
  }

  setAttract(sceneIdx = this.sceneIndex) {
    this.state = 'attract';
    this.paused = false;
    this.input.capture = false;
    this.attractT = 0;
    this.bossGlow = 0;
    this.hurtFlash = 0;
    this.flash = 0;
    this.shake = 0;
    this.bulletsClearVisual();
    this.sceneIndex = sceneIdx;
    this.scene = SCENES[sceneIdx];
    this.bgMat.uniforms.uMode.value = this.scene.mode;
    this.buildGround();
    if (this.playerGroup) this.playerGroup.visible = false;
    this.bossGroup.visible = false;
    this.bossGroup.visible = false;
    if (this.boss) { this.disposeGroup(this.bossGroup); this.boss = null; }
    this.clearAllEntities();
    this.fxClear();
    this.reticleGroup.visible = false;
    this.attractGroup.visible = true;
    this.buildAttract();
    this.bgMat.uniforms.uMode.value = this.scene.mode;
  }

  bulletsClearVisual() {
    this.enemyBullets.length = 0;
    this.playerBullets.length = 0;
    this.poolEBOrb.count = 0; this.poolEBDia.count = 0; this.poolPB.count = 0;
    this.poolEBOrb.visible = false; this.poolEBDia.visible = false; this.poolPB.visible = false;
  }

  clearAllEntities() {
    for (const e of this.enemies) this.removeMesh(e.group);
    this.enemies.length = 0;
    for (const p of this.pickups) this.removeMesh(p.group);
    this.pickups.length = 0;
    for (const z of this.zones) this.removeMesh(z.group);
    this.zones.length = 0;
    this.pendingSpawns.length = 0;
    this.telegraphs.forEach((l) => { l.visible = false; });
    this.beamPool.begin(); this.beamPool.end();
    this.activeBeams.length = 0;
  }

  fxClear() {
    this.particles.clear();
    this.shockwaves.clear();
  }

  removeMesh(group) {
    if (!group) return;
    if (group.parent) group.parent.remove(group);
    group.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) m.dispose();
      }
    });
  }

  // ══════════════════════ 玩家与战斗单位构建 ══════════════════════
  buildPlayerGroup() {
    if (!this.scene) return;
    const pal = this.scene.colors;
    const g = new THREE.Group();
    const halo = this.makeGlowSprite(pal.primary, 86, 0.15, this.tex.orb, 1.25);
    const wingL = this.neonShape([[-2, -9], [-11, -27], [-27, -22], [-17, -7]], '#191441', pal.secondary, { outlineWidth: 2.4, outlineMult: 2.1, renderOrder: 20 });
    const wingR = this.neonShape([[-2, 9], [-17, 7], [-27, 22], [-11, 27]], '#191441', pal.secondary, { outlineWidth: 2.4, outlineMult: 2.1, renderOrder: 20 });
    const hull = this.neonShape([[32, 0], [-4, -9], [-15, -21], [-25, -10], [-18, 0], [-25, 10], [-15, 21], [-4, 9]], '#0d1942', pal.primary, { outlineWidth: 3.0, outlineMult: 2.4, renderOrder: 21 });
    const cockpit = this.neonShape([[18, 0], [4, -5.5], [0, 0], [4, 5.5]], pal.primary, '#ffffff', { fillMult: 1.5, fillOpacity: 0.8, additiveFill: true, outlineWidth: 1.4, outlineMult: 2.0, renderOrder: 22 });
    const engine = this.makeGlowSprite(pal.gold, 46, 0.6, this.tex.orb, 1.5);
    engine.position.set(-27, 0, 0);
    const shieldRing = this.makeRingMesh(34, 36.5, pal.primary, 0.28, 1.8, 0, TAU, 64);
    shieldRing.position.z = 1;
    const odRing = this.makeRingMesh(43, 48, '#ffffff', 0.85, 1.6, 0, TAU, 72);
    odRing.position.z = 1;
    odRing.visible = false;
    const core = new THREE.Group();
    core.add(wingL, wingR, hull, cockpit, engine);
    g.add(halo, shieldRing, odRing, core);
    g.traverse((o) => {
      if (o.isMesh || o.isSprite) {
        if (o.renderOrder < 19) o.renderOrder = 20 + (o.renderOrder || 0) * 0.01;
      }
    });
    halo.renderOrder = 19;
    g.position.z = 2;
    this.playerGroup = g;
    this.playerParts = { core, halo, shieldRing, odRing, engine };
    this.scene3.add(g);
    if (this.player) {
      this.player.group = g;
    }
  }

  createPlayerState() {
    if (!this.playerGroup) this.buildPlayerGroup();
    const p = {
      x: 0, y: -this.H * 0.27, vx: 0, vy: 0, r: 9,
      hp: 100, maxHp: 100, invuln: 1.6,
      dash: { cd: 0, max: 1.05, t: 0, dx: 1, dy: 0, dur: 0.17 },
      weapon: 0, switchCd: 0, fireCd: 0, shotFlip: 0,
      overdrive: 0.35, odActive: 0, odDur: 6.2,
      aim: Math.PI / 2, group: this.playerGroup,
      trailT: 0, grazeFxT: 0,
    };
    this.playerGroup.visible = true;
    this.playerGroup.position.set(p.x, p.y, 2);
    this.playerGroup.rotation.z = p.aim;
    return p;
  }

  buildEnemyMesh(type, c1, c2) {
    const g = new THREE.Group();
    const R = ENEMY_TYPES[type].r;
    const halo = this.makeGlowSprite(c1, R * 3.1, 0.2, this.tex.orb, 1.2);
    g.add(halo);
    let body;
    if (type === 'drifter') {
      body = this.neonShape([[25, 0], [3, -12], [-16, -18], [-9, -4], [-14, 0], [-9, 4], [-16, 18], [3, 12]], '#181038', c1, { outlineWidth: 2.6, outlineMult: 2.3 });
      g.add(body);
      const eye = this.neonShape([[11, 0], [0, -5], [-4, 0], [0, 5]], c1, null, { fillMult: 2.0, additiveFill: true, fillOpacity: 1 });
      body.add(eye);
    } else if (type === 'orbiter') {
      body = this.neonShape([[29, 0], [14, 22], [-14, 22], [-29, 0], [-14, -22], [14, -22]], '#0d1c38', c1, { outlineWidth: 2.6, outlineMult: 2.3 });
      g.add(body);
      const inner = this.neonShape([[13, 0], [0, 13], [-13, 0], [0, -13]], c1, c2, { fillMult: 1.6, fillOpacity: 0.5, additiveFill: true, outlineWidth: 1.8, outlineMult: 2.2 });
      g.add(inner);
      g.userData.inner = inner;
    } else if (type === 'weaver') {
      body = this.neonShape([[23, 0], [-2, -10], [-23, -23], [-10, 0], [-23, 23], [-2, 10]], '#1c1040', c1, { outlineWidth: 2.4, outlineMult: 2.3 });
      g.add(body);
      const core = this.neonShape([[8, 0], [0, -4], [-6, 0], [0, 4]], c2, null, { fillMult: 2.0, additiveFill: true, fillOpacity: 1 });
      body.add(core);
    } else if (type === 'splitter') {
      const outer = this.neonShape([[30, 0], [14, -19], [-14, -19], [-30, 0], [-14, 19], [14, 19]], '#22133f', c1, { outlineWidth: 2.8, outlineMult: 2.3 });
      g.add(outer);
      const inner = this.neonShape([[16, 0], [0, 12], [-16, 0], [0, -12]], c2, c1, { fillMult: 1.4, fillOpacity: 0.45, additiveFill: true, outlineWidth: 2.0, outlineMult: 2.1 });
      g.add(inner);
      g.userData.inner = inner;
    } else if (type === 'mite') {
      body = this.neonShape([[16, 0], [-9, -11], [-5, 0], [-9, 11]], c1, '#ffffff', { fillMult: 1.9, fillOpacity: 0.8, additiveFill: true, outlineWidth: 1.9, outlineMult: 2.2 });
      g.add(body);
    } else if (type === 'charger') {
      body = this.neonShape([[33, 0], [5, -11], [-18, -17], [-10, 0], [-18, 17], [5, 11]], '#2a1024', c1, { outlineWidth: 2.8, outlineMult: 2.4 });
      g.add(body);
      const core = this.neonShape([[16, 0], [-2, -4], [-7, 0], [-2, 4]], c2, null, { fillMult: 2.2, additiveFill: true, fillOpacity: 1 });
      body.add(core);
    } else {
      const outer = this.neonShape([[42, 0], [18, -16], [8, -34], [-8, -20], [-34, -26], [-22, -8], [-38, 0], [-22, 8], [-34, 26], [-8, 20], [8, 34], [18, 16]], '#241b28', c1, { outlineWidth: 3.2, outlineMult: 2.4, fillOpacity: 0.95 });
      g.add(outer);
      const inner = this.neonShape([[20, 0], [0, 20], [-20, 0], [0, -20]], c2, c1, { fillMult: 1.5, fillOpacity: 0.42, additiveFill: true, outlineWidth: 2.2, outlineMult: 2.2 });
      g.add(inner);
      const ring = this.makeRingMesh(R * 1.35, R * 1.44, c1, 0.55, 2.0, 0.2, 2.2, 48);
      g.add(ring);
      const ring2 = this.makeRingMesh(R * 1.35, R * 1.44, c2, 0.5, 2.0, Math.PI + 0.2, 2.2, 48);
      g.add(ring2);
      g.userData.inner = inner;
    }
    g.traverse((o) => { if (o.isMesh || o.isSprite) o.renderOrder = o.isSprite ? 9 : 11; });
    halo.renderOrder = 9;
    return g;
  }

  // ══════════════════════ 主循环帧 ══════════════════════
  frame(dtRaw, now) {
    dtRaw = Math.min(Math.max(dtRaw, 0.0001), 0.05);
    this.visualT += dtRaw;
    const en = this.audio.readEnergy(dtRaw);
    this.energySmooth += (en.energy - this.energySmooth) * Math.min(1, dtRaw * 9);
    this.input.capture = this.state === 'playing';

    if (this.state === 'attract') {
      this.attractT = (this.attractT || 0) + dtRaw;
      this.updateAttract(dtRaw);
      this.updateVisuals(dtRaw, dtRaw);
      this.render();
      return;
    }

    const gp = this.input.gamepad;
    if (this.state === 'playing' && (this.input.hit('Escape', 'KeyP') || gp.just[9])) {
      this.setPaused(true);
      this.render();
      return;
    }
    if (this.state === 'paused') {
      if (this.input.hit('Escape', 'KeyP') || gp.just[9]) {
        this.setPaused(false);
        return;
      }
      this.updateVisuals(dtRaw, 0);
      this.render();
      return;
    }

    const dt = dtRaw * this.timeScale;
    if (this.state === 'playing') {
      this.updatePlaying(dt, dtRaw);
    } else if (this.state === 'dying') {
      this.updateDying(dtRaw);
    } else if (this.state === 'transition') {
      this.updateTransition(dtRaw);
    }
    this.updateVisuals(dtRaw, dt);
    this.render();
  }

  setPaused(p) {
    if (p && this.state === 'playing') {
      this.state = 'paused';
      this.audio.pause();
      this.input.reset();
      this.callbacks.onPauseChange?.(true);
    } else if (!p && this.state === 'paused') {
      this.state = 'playing';
      this.audio.resume().catch(() => {});
      this.input.reset();
      this.callbacks.onPauseChange?.(false);
    }
  }

  togglePause() {
    if (this.state === 'playing') this.setPaused(true);
    else if (this.state === 'paused') this.setPaused(false);
  }

  updateAttract(dt) {
    this.attractT += 0;
    const t = this.visualT;
    const pal = this.scene.colors;
    if (this.attractRingA) {
      this.attractRingA.rotation.z += dt * 0.22;
      this.attractRingB.rotation.z -= dt * 0.45;
      this.attractPrismA.rotation.z += dt * 0.3;
      this.attractPrismB.rotation.z -= dt * 0.16;
    }
    if (this.attractOrbits) {
      for (const s of this.attractOrbits) {
        const a = s.userData.phase + t * 0.24;
        s.position.set(Math.cos(a) * s.userData.rad, Math.sin(a) * s.userData.rad, 0);
        s.rotation.z = a + Math.PI / 2 + Math.sin(t * 1.2 + s.userData.phase) * 0.3;
      }
    }
    if (this.attractCenter) {
      const pulse = 1 + 0.035 * Math.sin(t * 2.1) + 0.02 * Math.sin(t * 5.2);
      this.attractCenter.scale.setScalar(pulse);
    }
    // 飘浮光尘
    if (Math.random() < dt * 26) {
      const c = this.attractCenter ? this.attractCenter.position : { x: 0, y: 0 };
      const a = Math.random() * TAU, r = rand(120, 360);
      this.particles.spawn({
        x: c.x + Math.cos(a) * r, y: c.y + Math.sin(a) * r,
        vx: -Math.sin(a) * rand(10, 40), vy: rand(8, 42),
        life: rand(1.6, 3.4), size: rand(8, 22), sizeEnd: 0,
        c0: hdrColor([pal.primary, pal.secondary, pal.gold, pal.accent][(Math.random() * 4) | 0], 1.4).toArray(),
        drag: 0.15, alpha: 0.7,
      });
    }
    if (this.attractT > 0.9) {
      this.attractT = 0;
      this.shockwaves.spawn(this.attractCenter?.position.x || 0, this.attractCenter?.position.y || 0, {
        r0: 235, r1: 330, life: 1.1, color: pal.primary, opacity: 0.32, ease: 2,
      });
    }
  }

  updateVisuals(dtRaw, dt) {
    const st = this.state;
    if (st !== 'paused') {
      const pdt = st === 'playing' ? dt : (st === 'attract' || st === 'transition' ? dtRaw : dtRaw * 0.55);
      this.particles.update(pdt);
      this.shockwaves.update(pdt);
    }
    // 节拍与背景 uniform
    const u = this.bgMat.uniforms;
    if (st === 'attract') {
      const p = Math.pow(0.5 + 0.5 * Math.sin(this.visualT * 3.9), 4);
      this.visPulse = 0.2 + 0.6 * p;
      this.visEnergy = 0.3 + 0.25 * p;
    } else if (st !== 'paused') {
      const b = this.beat;
      this.visPulse = clamp(b.pulse * (0.6 + 0.4 * this.energySmooth) + 0.16 * this.energySmooth, 0, 1.25);
      this.visEnergy = clamp(0.22 + 0.78 * this.energySmooth, 0, 1);
    }
    u.uTime.value = this.visualT;
    u.uBeat.value = this.visPulse;
    u.uEnergy.value = this.visEnergy;
    u.uAspect.value = this.W / this.H;
    u.uBoss.value = this.bossGlow;
    u.uHurt.value = this.hurtFlash;
    u.uFlash.value = this.flash;

    // 地面法阵跟随节拍呼吸
    const pdt = st === 'paused' ? 0 : (st === 'playing' ? dt : dtRaw);
    for (const sp of this.groundSpinners) sp.obj.rotation.z += sp.speed * pdt;
    const scl = 1 + 0.018 * this.visPulse;
    for (const o of this.groundSigilScale || []) o.scale.setScalar(scl);
    for (const gm of this.groundMats || []) gm.mat.opacity = gm.base * (0.72 + 0.55 * this.visPulse);

    // 相机震动
    const sh = this.shake;
    this.camera.position.set((Math.random() - 0.5) * sh, (Math.random() - 0.5) * sh, 500);
    this.camera.lookAt(this.camera.position.x, this.camera.position.y, 0);
    if (st !== 'paused') this.shake *= Math.exp(-dtRaw * 8.5);

    this.syncBulletPools();
    this.syncReticle();
  }

  syncReticle() {
    const g = this.reticleGroup;
    if (this.state !== 'playing' && this.state !== 'paused') { g.visible = false; return; }
    if (!this.player) { g.visible = false; return; }
    const w = WEAPONS[this.player.weapon];
    for (const m of this.reticleMats) {
      m.color.copy(hdrColor(this.player?.odActive > 0 ? '#ffffff' : w.color, 2.1));
    }
    g.visible = true;
    g.position.set(this.reticleX ?? this.player.x, this.reticleY ?? this.player.y, 0);
    g.rotation.z = this.visualT * 1.2;
    const s = 1 + 0.16 * Math.max(0, this.player.fireCd < 0.06 ? 1 : 0);
    g.scale.setScalar(s);
  }

  syncBulletPools() {
    // 玩家子弹
    {
      const mesh = this.poolPB;
      const cap = mesh.instanceMatrix.count;
      let n = 0;
      for (const b of this.playerBullets) {
        if (b.dead || n >= cap) continue;
        const ang = Math.atan2(b.vy, b.vx);
        this._quat.setFromAxisAngle(this._zAxis, ang);
        this._pos.set(b.x, b.y, 0);
        this._scl.set(b.r * 4.4, b.r * 1.85, 1);
        this._mat4.compose(this._pos, this._quat, this._scl);
        mesh.setMatrixAt(n, this._mat4);
        this._col.setRGB(b.rgb[0], b.rgb[1], b.rgb[2]);
        mesh.setColorAt(n, this._col);
        n++;
      }
      mesh.count = n;
      mesh.visible = n > 0;
      if (n > 0) {
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
    }
    // 敌方圆形弹
    {
      const mesh = this.poolEBOrb;
      const cap = mesh.instanceMatrix.count;
      let n = 0;
      for (const b of this.enemyBullets) {
        if (b.dead || b.shape === 'diamond' || n >= cap) continue;
        const pulse = 1 + 0.07 * Math.sin(b.age * 14 + b.seed);
        const s = b.r * 3.25 * pulse;
        this._quat.identity();
        this._pos.set(b.x, b.y, 0);
        this._scl.set(s, s, 1);
        this._mat4.compose(this._pos, this._quat, this._scl);
        mesh.setMatrixAt(n, this._mat4);
        this._col.setRGB(b.rgb[0], b.rgb[1], b.rgb[2]);
        mesh.setColorAt(n, this._col);
        n++;
      }
      mesh.count = n;
      mesh.visible = n > 0;
      if (n > 0) {
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
    }
    // 敌方菱形弹
    {
      const mesh = this.poolEBDia;
      const cap = mesh.instanceMatrix.count;
      let n = 0;
      for (const b of this.enemyBullets) {
        if (b.dead || b.shape !== 'diamond' || n >= cap) continue;
        const ang = Math.atan2(b.vy, b.vx);
        const s = b.r * 3.3;
        this._quat.setFromAxisAngle(this._zAxis, ang + b.age * 1.6);
        this._pos.set(b.x, b.y, 0);
        this._scl.set(s, s, 1);
        this._mat4.compose(this._pos, this._quat, this._scl);
        mesh.setMatrixAt(n, this._mat4);
        this._col.setRGB(b.rgb[0], b.rgb[1], b.rgb[2]);
        mesh.setColorAt(n, this._col);
        n++;
      }
      mesh.count = n;
      mesh.visible = n > 0;
      if (n > 0) {
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
    }
  }

  render() {
    this.composer.render();
  }

  // ══════════════════════ 开局 / 关卡流程 ══════════════════════
  async startRun(cfg) {
    const sceneIndex = clamp(cfg.sceneIndex ?? 0, 0, SCENES.length - 1);
    const diff = DIFFICULTIES.find((d) => d.id === cfg.difficulty) || DIFFICULTIES[1];
    const bpm = cfg.song?.bpm || 120;
    this.audio.pause();
    // 立刻脱离旧状态：等待音频加载期间，上一局的 stage 过渡不再继续计时（否则可能误触发结算）
    this.state = 'loading';
    await this.audio.load(cfg.url, { bpm, offsetBeats: cfg.song?.offsetBeats || 0, loop: true });
    await this.audio.play();
    this.runConfig = { ...cfg, sceneIndex, difficulty: diff.id, mode: cfg.mode === 'boss' ? 'boss' : 'tour' };
    this.sceneIndex = sceneIndex;
    this.startScene = sceneIndex;
    this.diff = diff;
    this.mode = cfg.mode === 'boss' ? 'boss' : 'tour';
    this.totalStages = this.mode === 'tour' ? SCENES.length : 1;
    this.stagesCleared = 0;
    this.runStats = this.emptyStats();
    this.score = 0; this.combo = 0; this.comboT = 0; this.odFlashT = 0;
    this.runClock = 0; this.timeScale = 1; this.flash = 0.9; this.hurtFlash = 0; this.shake = 0;
    this.bossGlow = 0; this.energySmooth = 0;
    this.attractGroup.visible = false;
    this.audio.sfx('select');
    this.loadScene(sceneIndex);
    // loadScene 在 attract 状态下会重建全息棱镜，这里再次隐藏，避免遮住战斗画面
    this.attractGroup.visible = false;
    this.player = this.createPlayerState();
    this.player.overdrive = 0.42;
    this.state = 'playing';
    this.input.capture = true;
    this.input.reset();
    this.beginStage(true);
    this.callbacks.onRunStart?.();
    return true;
  }

  restart() {
    if (this.runConfig) return this.startRun(this.runConfig);
    return Promise.resolve(false);
  }

  quitToMenu() {
    this.audio.stop();
    this.disposeBoss();
    this.clearAllEntities();
    this.fxClear();
    this.zones.forEach((z) => this.removeMesh(z.group)); this.zones.length = 0;
    if (this.playerGroup) this.playerGroup.visible = false;
    this.player = null;
    this.input.capture = false;
    const idx = this.sceneIndex;
    this.setAttract(idx);
  }

  clearTransient() {
    for (const e of this.enemies) this.removeMesh(e.group);
    this.enemies.length = 0;
    this.enemyBullets.length = 0;
    this.playerBullets.length = 0;
    for (const p of this.pickups) this.removeMesh(p.group);
    this.pickups.length = 0;
    for (const z of this.zones) this.removeMesh(z.group);
    this.zones.length = 0;
    this.pendingSpawns.length = 0;
    this.ejectAllTelegraphs();
    this.disposeBoss();
    this.beamPool.begin(); this.beamPool.end();
    this.activeBeams.length = 0;
  }

  disposeBoss() {
    if (this.bossGroup) {
      if (this.bossGroup.parent) this.scene3.remove(this.bossGroup);
      this.disposeGroup(this.bossGroup);
    }
    this.boss = null;
  }

  beginStage(first) {
    this.clearTransient();
    this.fxClear();
    const bd = 60 / (this.audio.bpm || 120);
    this.waveInterval = clamp(8 * bd, 1.55, 3.5);
    const pre = this.mode === 'boss' ? 0 : this.waveInterval * 6;
    this.bossStartT = this.mode === 'boss' ? 1.5 : pre + 1.9;
    this.bossWarnT = this.mode === 'boss' ? 0.05 : Math.max(0.2, this.bossStartT - 2.9);
    this.stageT = 0;
    this.stageIntroT = 2.7;
    this.waveStep = 0;
    this.bossWarned = false;
    this.bossDefeated = false;
    this.timeScale = 1;
    this.extraStageT = 0;
    this.transition = null;
    const p = this.player;
    if (p) {
      p.x = 0; p.y = -this.H * 0.27; p.vx = 0; p.vy = 0;
      p.invuln = Math.max(p.invuln, 1.5);
      p.dash.cd = 0; p.dash.t = 0;
      p.group.visible = true;
      if (!first) p.hp = Math.min(p.maxHp, p.hp + 26);
      p.overdrive = Math.min(1, p.overdrive + (first ? 0 : 0.15));
      p.group.position.set(p.x, p.y, 2);
    }
    this.bossGlow = 0;
    this.hurtFlash = 0;
    if (this.mode === 'boss') this.flash = 0.55;
  }

  updatePlaying(dt, dtRaw) {
    this.runClock += dt;
    this.stageT += dt;
    this.stageIntroT = Math.max(0, this.stageIntroT - dtRaw);
    this.beat = this.audio.beatInfo();
    if (!this.boss?.dying) this.timeScale += (1 - this.timeScale) * Math.min(1, dtRaw * 4);
    this.updatePlayer(dt, dtRaw);
    this.updateZones(dt);
    this.updatePending(dt);
    this.updateWaveAndBoss(dt, dtRaw);
    this.checkBeamCollisions();
    this.tgUsed = 0;
    this.updateEnemies(dt);
    this.hideUnusedTelegraphs();
    this.updatePlayerBullets(dt);
    this.updateEnemyBullets(dt);
    this.updatePickups(dt);
    if (this.comboT > 0) {
      this.comboT -= dt;
      if (this.comboT <= 0) this.combo = 0;
    }
    this.odFlashT = Math.max(0, this.odFlashT - dtRaw);
    this.hurtFlash = Math.max(0, this.hurtFlash - dtRaw * 2.1);
    this.flash *= Math.exp(-dtRaw * 5.0);
    const targetGlow = this.boss && this.boss.active && !this.boss.dying ? 0.62 + 0.18 * this.boss.phase + (this.boss.entering ? 0.2 : 0) : (this.bossWarned && !this.boss ? 0.25 : 0);
    this.bossGlow += (targetGlow - this.bossGlow) * Math.min(1, dtRaw * 2.2);
  }

  // ══════════════════════ 玩家更新 ══════════════════════
  updatePlayer(dt, dtRaw) {
    const p = this.player;
    const input = this.input;
    const gp = input.gamepad;
    const W = this.W, H = this.H;
    p.invuln = Math.max(0, p.invuln - dt);
    p.dash.cd = Math.max(0, p.dash.cd - dt);
    p.dash.t = Math.max(0, p.dash.t - dt);
    p.switchCd = Math.max(0, p.switchCd - dt);
    p.fireCd -= dt;
    const wasOd = p.odActive > 0;
    p.odActive = Math.max(0, p.odActive - dt);
    if (wasOd && p.odActive <= 0) {
      // 超载结束
      p.overdrive = 0;
      this.shockwaves.spawn(p.x, p.y, { r0: 30, r1: 220, life: 0.5, color: '#ffffff', opacity: 0.7 });
    }

    // 武器切换
    let nw = -1;
    if (input.hit('KeyQ') || gp.just[4]) nw = (p.weapon + 2) % WEAPONS.length;
    if (input.hit('KeyE') || gp.just[5]) nw = (p.weapon + 1) % WEAPONS.length;
    if (input.hit('Digit1')) nw = 0;
    if (input.hit('Digit2')) nw = 1;
    if (input.hit('Digit3')) nw = 2;
    if (input.mouse.wheel !== 0) nw = (p.weapon + (input.mouse.wheel > 0 ? 1 : WEAPONS.length - 1)) % WEAPONS.length;
    if (nw >= 0 && nw !== p.weapon && p.switchCd <= 0) {
      p.weapon = nw; p.switchCd = 0.16; p.fireCd = Math.min(p.fireCd, 0.02);
      this.audio.sfx('select');
      this.shockwaves.spawn(p.x, p.y, { r0: 18, r1: 80, life: 0.3, color: WEAPONS[nw].color, opacity: 0.6 });
      this.particles.burst(p.x, p.y, { count: 10, colors: [WEAPONS[nw].color, '#ffffff'], speedMin: 60, speedMax: 220, lifeMin: 0.2, lifeMax: 0.45, sizeMin: 8, sizeMax: 16 });
    }

    // 移动输入
    let mx = 0, my = 0;
    if (input.down('KeyW', 'ArrowUp')) my += 1;
    if (input.down('KeyS', 'ArrowDown')) my -= 1;
    if (input.down('KeyA', 'ArrowLeft')) mx -= 1;
    if (input.down('KeyD', 'ArrowRight')) mx += 1;
    if (gp.connected && gp.lmag > 0.05) { mx += gp.lx; my -= gp.ly; }
    const ml = Math.hypot(mx, my);
    if (ml > 1) { mx /= ml; my /= ml; }

    // 鼠标 → 世界坐标
    const mw = { x: input.mouse.nx * W / 2, y: input.mouse.ny * H / 2 };

    // 瞄准来源判断
    if (input.mouse.moved > 0.02) { this.lastAim = 'mouse'; input.mouse.moved = 0; }
    if (gp.rmag > 0.28 || (gp.connected && gp.any && gp.rmag > 0.05)) this.lastAim = 'gamepad';
    let aim = p.aim;
    let retX = p.x + Math.cos(p.aim) * 220, retY = p.y + Math.sin(p.aim) * 220;
    if (this.lastAim === 'gamepad' && gp.connected && gp.rmag > 0.28) {
      aim = Math.atan2(gp.ry, -gp.rx);
      retX = p.x + Math.cos(aim) * 270; retY = p.y + Math.sin(aim) * 270;
      this.reticleTarget = null;
    } else if (this.lastAim === 'mouse') {
      aim = Math.atan2(mw.y - p.y, mw.x - p.x);
      retX = mw.x; retY = mw.y;
    } else {
      // 手柄无右摇杆输入：自动瞄准最近目标
      let best = null, bd = 1e12;
      for (const e of this.enemies) {
        if (e.dead || e.spawnT > 0) continue;
        const d = dist2(p.x, p.y, e.x, e.y);
        if (d < bd) { bd = d; best = { x: e.x, y: e.y }; }
      }
      if (this.boss && this.boss.active && !this.boss.dying) {
        const d = dist2(p.x, p.y, this.boss.x, this.boss.y);
        if (d < bd) { bd = d; best = { x: this.boss.x, y: this.boss.y }; }
      }
      if (best) {
        aim = Math.atan2(best.y - p.y, best.x - p.x);
        retX = best.x; retY = best.y;
      } else {
        aim = Math.atan2(mw.y - p.y, mw.x - p.x);
        retX = p.x + Math.cos(aim) * 230; retY = p.y + Math.sin(aim) * 230;
      }
    }
    p.aim = aim;
    this.reticleX = retX; this.reticleY = retY;

    // 冲刺
    const wantDash = input.hit('Space', 'ShiftLeft', 'ShiftRight') || gp.just[6] || gp.just[1];
    if (wantDash && p.dash.cd <= 0 && p.dash.t <= 0) {
      let dx = mx, dy = my;
      if (Math.hypot(dx, dy) < 0.1) { dx = Math.cos(aim); dy = Math.sin(aim); }
      const dl = Math.hypot(dx, dy) || 1;
      p.dash.dx = dx / dl; p.dash.dy = dy / dl;
      p.dash.t = p.dash.dur; p.dash.cd = p.dash.max;
      p.vx = p.dash.dx * 1820; p.vy = p.dash.dy * 1820;
      this.audio.sfx('dash');
      this.input.rumble(0.25, 0.35, 70);
      this.shockwaves.spawn(p.x, p.y, { r0: 16, r1: 92, life: 0.32, color: WEAPONS[p.weapon].color, opacity: 0.75 });
      this.particles.burst(p.x, p.y, { count: 16, colors: [WEAPONS[p.weapon].color, '#ffffff', this.scene.colors.secondary], speedMin: 40, speedMax: 280, angle: Math.atan2(-p.dash.dy, -p.dash.dx), spread: 1.4, lifeMin: 0.2, lifeMax: 0.5, sizeMin: 10, sizeMax: 22 });
    }

    // 位移
    if (p.dash.t > 0) {
      p.x += p.dash.dx * 1780 * dt;
      p.y += p.dash.dy * 1780 * dt;
      p.trailT -= dt;
      if (p.trailT <= 0) {
        p.trailT = 0.014;
        const cols = [this.scene.colors.primary, this.scene.colors.secondary, this.scene.colors.gold, '#ffffff'];
        this.particles.burst(p.x, p.y, { count: 2, colors: cols, speedMin: 10, speedMax: 90, lifeMin: 0.25, lifeMax: 0.55, sizeMin: 14, sizeMax: 28, drag: 1.8 });
      }
    } else {
      const speed = 480;
      const k = Math.min(1, dt * 14);
      p.vx += (mx * speed - p.vx) * k;
      p.vy += (my * speed - p.vy) * k;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
    const bx = W / 2 - 30, by = H / 2 - 30;
    if (p.x < -bx) { p.x = -bx; p.vx = Math.max(0, p.vx); }
    if (p.x > bx) { p.x = bx; p.vx = Math.min(0, p.vx); }
    if (p.y < -by) { p.y = -by; p.vy = Math.max(0, p.vy); }
    if (p.y > by) { p.y = by; p.vy = Math.min(0, p.vy); }

    // 超载触发
    const wantOd = input.hit('KeyF') || input.mouse.rightJust || gp.just[3] || gp.just[2];
    if (wantOd && p.overdrive >= 0.999 && p.odActive <= 0) {
      p.overdrive = 0; p.odActive = p.odDur; p.invuln = Math.max(p.invuln, 0.55);
      this.odFlashT = 2.4;
      this.audio.sfx('overdrive');
      this.input.rumble(0.8, 0.9, 380);
      this.shake = Math.max(this.shake, 10);
      this.flash = Math.max(this.flash, 0.28);
      const cols = [this.scene.colors.primary, this.scene.colors.secondary, this.scene.colors.gold, '#ffffff'];
      for (let i = 0; i < 3; i++) this.shockwaves.spawn(p.x, p.y, { r0: 24, r1: 250 + i * 90, life: 0.65 + i * 0.12, color: cols[i % cols.length], opacity: 0.85, delay: i * 0.06 });
      this.particles.burst(p.x, p.y, { count: 46, colors: cols, speedMin: 100, speedMax: 520, lifeMin: 0.4, lifeMax: 1.0, sizeMin: 12, sizeMax: 30, drag: 2.0 });
    }

    // 开火
    const firing = input.mouse.left || input.down('KeyJ') || gp.fire > 0.32;
    if (firing && p.fireCd <= 0) this.fireWeapon();

    // 视觉
    const g = p.group;
    g.visible = true;
    g.position.set(p.x, p.y, 2);
    g.rotation.z = aim;
    const blink = p.invuln > 0 && p.dash.t <= 0;
    g.visible = !(blink && Math.floor(this.visualT * 22) % 2 === 0);
    const parts = this.playerParts;
    if (parts) {
      const beatP = this.beat.pulse || 0;
      parts.engine.scale.setScalar((30 + 8 * Math.sin(this.visualT * 34) + 10 * beatP) * (p.odActive > 0 ? 1.3 : 1));
      parts.engine.material.color.copy(hdrColor(p.odActive > 0 ? '#ffffff' : this.scene.colors.gold, 1.8));
      parts.halo.material.opacity = 0.10 + 0.05 * beatP + (p.odActive > 0 ? 0.14 : 0);
      parts.halo.scale.setScalar(78 + 8 * beatP + (p.odActive > 0 ? 22 : 0));
      parts.shieldRing.visible = p.invuln > 0 || p.odActive > 0;
      parts.shieldRing.material.opacity = p.odActive > 0 ? 0.42 : 0.22 + 0.16 * Math.sin(this.visualT * 18);
      parts.shieldRing.rotation.z = this.visualT * 1.4;
      parts.odRing.visible = p.odActive > 0;
      if (parts.odRing.visible) {
        const hue = (this.visualT * 0.55) % 1;
        parts.odRing.material.color.setHSL(hue, 1, 0.62).multiplyScalar(2.0);
        parts.odRing.rotation.z = -this.visualT * 2.6;
        const k = 1 + 0.05 * Math.sin(this.visualT * 16);
        parts.odRing.scale.setScalar(k);
      }
    }
    // 引擎尾焰
    p.trailT -= dt;
    if (p.trailT <= 0 && (Math.abs(p.vx) + Math.abs(p.vy) > 60 || p.odActive > 0)) {
      p.trailT = p.odActive > 0 ? 0.025 : 0.045;
      const cols = p.odActive > 0 ? [this.scene.colors.primary, this.scene.colors.secondary, this.scene.colors.gold] : [this.scene.colors.primary, this.scene.colors.gold];
      const ex = p.x - Math.cos(aim) * 27, ey = p.y - Math.sin(aim) * 27;
      this.particles.spawn({
        x: ex + rand(-4, 4), y: ey + rand(-4, 4), vx: -Math.cos(aim) * rand(40, 130) + rand(-30, 30), vy: -Math.sin(aim) * rand(40, 130) + rand(-30, 30),
        life: rand(0.2, 0.42), size: rand(12, 22), sizeEnd: 0,
        c0: hdrColor(cols[(Math.random() * cols.length) | 0], 1.7).toArray(), drag: 2.2,
      });
    }
  }

  get multi() {
    const base = 1 + Math.min(3, Math.floor(this.combo / 8) * 0.25);
    return base * (this.player?.odActive > 0 ? 1.5 : 1);
  }

  fireWeapon() {
    const p = this.player;
    const w = WEAPONS[p.weapon];
    const od = p.odActive > 0;
    const D = this.diff.score;
    p.fireCd = Math.max(p.fireCd, -0.02) + w.cd * (od ? 0.56 : 1);
    const base = p.aim;
    const cx = Math.cos(base), sy = Math.sin(base);
    const mx = p.x + cx * 30, my = p.y + sy * 30;
    const hue = (this.visualT * 1.4) % 1;
    const rainbow = () => {
      const c = new THREE.Color().setHSL(hue, 1, 0.6);
      return [c.r * 2.3, c.g * 2.3, c.b * 2.3];
    };
    const add = (angle, speed, r, dmg, pierce, rgb, ox = 0, oy = 0) => {
      if (this.playerBullets.length >= 430) return;
      this.playerBullets.push({
        x: mx + ox, y: my + oy, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed,
        r, dmg, pierce, life: 1.25, rgb, dead: false, hit: new Set(), counted: false, age: 0,
      });
      this.runStats.shots++;
    };
    const dmgMul = od ? 1.35 : 1;
    if (w.key === 'pulse') {
      const rgb = od ? rainbow() : hdrColor(w.color, 2.3).toArray();
      if (od) {
        add(base - 0.1, w.speed, w.r, w.dmg * dmgMul, 0, rgb, 0, 0);
        add(base, w.speed, w.r, w.dmg * dmgMul, 1, rgb, 0, 0);
        add(base + 0.1, w.speed, w.r, w.dmg * dmgMul, 0, rgb, 0, 0);
      } else {
        p.shotFlip ^= 1;
        const side = p.shotFlip ? 7 : -7;
        add(base + rand(-0.018, 0.018), w.speed, w.r, w.dmg, 0, rgb, -sy * side, cx * side);
      }
      this.audio.sfx('shoot_pulse');
    } else if (w.key === 'spread') {
      const rgb = od ? rainbow() : hdrColor(w.color, 2.3).toArray();
      const n = od ? 9 : w.count;
      const spread = od ? 0.78 : w.spread;
      for (let i = 0; i < n; i++) {
        const a = base + (i / (n - 1) - 0.5) * spread;
        add(a, w.speed * rand(0.92, 1.06), w.r, w.dmg * dmgMul, 0, rgb);
      }
      this.audio.sfx('shoot_spread');
    } else {
      const rgb = od ? rainbow() : hdrColor(w.color, 2.4).toArray();
      if (od) {
        add(base, w.speed, w.r, w.dmg * dmgMul, w.pierce + 1, rgb, 0, 0);
        add(base, w.speed * 0.92, w.r * 0.85, w.dmg * dmgMul, w.pierce, rgb, -sy * 16, cx * 16);
        add(base, w.speed * 0.92, w.r * 0.85, w.dmg * dmgMul, w.pierce, rgb, sy * 16, -cx * 16);
      } else {
        add(base, w.speed, w.r, w.dmg, w.pierce, rgb);
      }
      this.audio.sfx('shoot_lance');
    }
    // 枪口火花
    this.particles.burst(mx, my, {
      count: w.key === 'spread' ? 9 : 4, colors: [od ? '#ffffff' : w.color, '#ffffff'], angle: base,
      spread: w.key === 'spread' ? 0.9 : 0.5, speedMin: 90, speedMax: 320,
      lifeMin: 0.1, lifeMax: 0.26, sizeMin: 8, sizeMax: 16, drag: 3,
    });
  }

  // ══════════════════════ 生成炸弹幕助手 ══════════════════════
  hdr(hex, mult = 2.0) {
    const c = new THREE.Color(hex);
    return [c.r * mult, c.g * mult, c.b * mult];
  }

  spawnEB(x, y, angle, speed, opts = {}) {
    if (this.enemyBullets.length >= 1650) return;
    const pal = this.scene.colors;
    const sp = speed * this.diff.speed;
    this.enemyBullets.push({
      x, y, vx: Math.cos(angle) * sp, vy: Math.sin(angle) * sp,
      r: opts.r ?? 9, shape: opts.shape || 'orb',
      rgb: this.hdr(opts.color || pal.enemy, opts.bright ?? 2.05),
      age: 0, life: opts.life ?? 10, curve: opts.curve || 0, accel: (opts.accel || 0) * this.diff.speed,
      bounce: opts.bounce || 0, grazed: false, seed: Math.random() * 20, dead: false,
    });
  }

  ring(x, y, count, speed, offset = 0, opts = {}) {
    const colors = opts.colors || [opts.color || this.scene.colors.enemy];
    for (let i = 0; i < count; i++) {
      const a = offset + (i * TAU) / count;
      if (opts.gapAngle !== undefined && Math.abs(angleDiff(a, opts.gapAngle)) < opts.gapHalf) continue;
      if (opts.skipEvery && (i + (opts.skipPhase || 0)) % opts.skipEvery === 0) continue;
      this.spawnEB(x, y, a, speed, {
        r: opts.r, color: colors[i % colors.length], shape: opts.shape, curve: opts.curve, accel: opts.accel, bounce: opts.bounce, bright: opts.bright,
      });
    }
  }

  fan(x, y, center, count, spread, speed, opts = {}) {
    const colors = opts.colors || [opts.color || this.scene.colors.enemy];
    for (let i = 0; i < count; i++) {
      const a = center + (count === 1 ? 0 : (i / (count - 1) - 0.5) * spread);
      this.spawnEB(x, y, a, speed, {
        r: opts.r, color: colors[i % colors.length], shape: opts.shape, bounce: opts.bounce, curve: opts.curve, accel: opts.accel, bright: opts.bright,
      });
    }
  }

  tickTimer(b, key, interval, dt, fn) {
    let t = (b.timers[key] ?? 0) - dt;
    if (t <= 0) {
      fn();
      t += interval;
      if (t <= 0) t = interval;
    }
    b.timers[key] = t;
  }

  rand(a, b) {
    return rand(a, b);
  }

  beam(b, angle, width, opacity, active, color) {
    this.beamPool.set(b.x, b.y, angle, 1800, width, color, opacity, active ? 0.28 : 0.42);
    if (active) this.activeBeams.push({ x: b.x, y: b.y, angle, len: 1800, half: width * 0.24 });
  }

  checkBeamCollisions() {
    const p = this.player;
    if (!p || this.state !== 'playing') return;
    for (const bm of this.activeBeams) {
      const dx = p.x - bm.x, dy = p.y - bm.y;
      const c = Math.cos(bm.angle), s = Math.sin(bm.angle);
      const along = dx * c + dy * s;
      if (along < -20 || along > bm.len) continue;
      const perp = Math.abs(-dx * s + dy * c);
      if (perp < bm.half + p.r * 0.55) {
        this.hitPlayer(16, bm.x + c * along, bm.y + s * along);
        break;
      }
    }
  }

  spawnWall(b, phase, forceAlternate = false) {
    if (this.enemyBullets.length > 1500) return;
    const W = this.W, H = this.H, pal = this.scene.colors;
    const n = b.wallN++ % 4;
    const speed = 228 + phase * 20;
    const gapSize = (phase >= 3 && !forceAlternate ? 3.1 : 4.2) * 42;
    const p = this.player;
    if (n === 0 || n === 1 || forceAlternate && b.wallN % 2 === 0) {
      const dir = n === 0 ? -1 : 1;
      const gapY = clamp(p.y + rand(-55, 55), -H / 2 + 90, H / 2 - 90);
      const x0 = dir < 0 ? W / 2 + 30 : -W / 2 - 30;
      for (let y = -H / 2 + 52; y <= H / 2 - 52; y += 42) {
        if (Math.abs(y - gapY) < gapSize / 2) continue;
        this.spawnEB(x0, y, dir < 0 ? Math.PI : 0, speed, {
          r: 9.5, color: (Math.round((y + H) / 42) % 2) ? pal.secondary : pal.bullet2, shape: 'diamond',
        });
      }
    } else {
      const dir = n === 2 ? -1 : 1;
      const gapX = clamp(p.x + rand(-65, 65), -W / 2 + 90, W / 2 - 90);
      const y0 = dir < 0 ? H / 2 + 30 : -H / 2 - 30;
      for (let x = -W / 2 + 50; x <= W / 2 - 50; x += 44) {
        if (Math.abs(x - gapX) < gapSize / 2) continue;
        this.spawnEB(x, y0, dir < 0 ? -Math.PI / 2 : Math.PI / 2, speed, {
          r: 9.5, color: (Math.round((x + W) / 44) % 2) ? pal.primary : pal.accent, shape: 'diamond',
        });
      }
    }
  }

  // ══════════════════════ 波次与 Boss 调度 ══════════════════════
  updateWaveAndBoss(dt, dtRaw) {
    if (!this.boss && !this.bossDefeated) {
      if (!this.bossWarned && this.stageT >= this.bossWarnT) {
        this.bossWarned = true;
        this.audio.sfx('boss_warn');
        this.input.rumble(0.3, 0.3, 120);
      }
      if (this.mode !== 'boss' && this.waveStep < 6) {
        const t0 = 1.45 + this.waveStep * this.waveInterval;
        if (this.stageT >= t0) {
          this.spawnWave(this.waveStep);
          this.waveStep++;
        }
      }
      if (this.stageT >= this.bossStartT) this.startBoss();
    }
    if (this.boss) this.updateBoss(dt, dtRaw);
  }

  spawnWave(step) {
    const W = this.W, H = this.H, pal = this.scene.colors;
    const name = WAVE_SEQUENCES[this.sceneIndex][step % 6];
    const portal = (type, x, y, delay = 0.75, opts = {}) => {
      if (this.enemies.length + this.pendingSpawns.length >= 32) return;
      x = clamp(x, -W / 2 + 64, W / 2 - 64);
      y = clamp(y, -H / 2 + 64, H / 2 - 64);
      this.pendingSpawns.push({ t: delay, type, x, y, opts });
      this.shockwaves.spawn(x, y, { r0: 58, r1: 18, life: delay, color: pal.enemy, opacity: 0.55, ease: 1 });
      this.particles.burst(x, y, { count: 6, colors: [pal.enemy, pal.bullet2], speedMin: 30, speedMax: 130, lifeMin: delay * 0.5, lifeMax: delay + 0.2, sizeMin: 8, sizeMax: 16 });
    };
    if (name === 'pincer') {
      for (let i = 0; i < 3; i++) {
        portal('drifter', -W / 2 + 96, -190 + i * 190, 0.55 + i * 0.13);
        portal('drifter', W / 2 - 96, -190 + i * 190, 0.62 + i * 0.13);
      }
    } else if (name === 'orbRing') {
      const R = Math.min(350, W * 0.3, H * 0.3);
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * TAU + 0.3;
        portal('drifter', Math.cos(a) * R, 30 + Math.sin(a) * R, 0.55 + i * 0.08);
      }
      portal('orbiter', -W * 0.26, H * 0.21, 0.8);
      portal('orbiter', W * 0.26, H * 0.21, 1.0);
    } else if (name === 'weavers') {
      portal('weaver', -W / 2 + 86, -80, 0.5, { vx: 178, amp: 82 });
      portal('weaver', -W / 2 + 86, 140, 0.64, { vx: 178, amp: 64 });
      portal('weaver', W / 2 - 86, 30, 0.58, { vx: -178, amp: 78 });
      portal('weaver', W / 2 - 86, -160, 0.72, { vx: -178, amp: 58 });
    } else if (name === 'chargers') {
      portal('charger', -W * 0.32, H * 0.22, 0.55);
      portal('charger', W * 0.32, H * 0.22, 0.68);
      portal('charger', -W * 0.22, -H * 0.1, 0.82);
      portal('charger', W * 0.22, -H * 0.1, 0.96);
    } else if (name === 'crossfire') {
      portal('orbiter', -W * 0.33, H * 0.24, 0.6);
      portal('orbiter', W * 0.33, H * 0.24, 0.75);
      portal('drifter', -W * 0.18, H * 0.16, 0.65);
      portal('drifter', 0, H * 0.19, 0.8);
      portal('drifter', W * 0.18, H * 0.16, 0.95);
      portal('weaver', W / 2 - 86, -110, 0.72, { vx: -182, amp: 70 });
      portal('weaver', -W / 2 + 86, -160, 0.86, { vx: 182, amp: 62 });
    } else if (name === 'elitePack') {
      portal('elite', 0, H * 0.21, 0.95);
      portal('weaver', -W / 2 + 86, 20, 0.7, { vx: 182, amp: 72 });
      portal('weaver', W / 2 - 86, -60, 0.82, { vx: -182, amp: 68 });
      portal('drifter', -W * 0.26, H * 0.12, 0.9);
      portal('drifter', W * 0.26, H * 0.12, 1.05);
    } else if (name === 'swarm') {
      for (let i = 0; i < 6; i++) {
        portal('mite', -W * 0.34 + i * (W * 0.136 / 1.0), H / 2 - 86, 0.5 + i * 0.07);
      }
      portal('drifter', -W * 0.3, -H * 0.05, 0.85);
      portal('drifter', W * 0.3, -H * 0.05, 1.0);
    }
  }

  updatePending(dt) {
    for (let i = this.pendingSpawns.length - 1; i >= 0; i--) {
      const p = this.pendingSpawns[i];
      p.t -= dt;
      if (p.t <= 0) {
        this.pendingSpawns.splice(i, 1);
        this.spawnEnemy(p.type, p.x, p.y, p.opts);
      }
    }
  }

  spawnEnemy(type, x, y, opts = {}) {
    const cfg = ENEMY_TYPES[type];
    if (!cfg) return;
    const pal = this.scene.colors;
    const hpMul = (this.diff.id === 'casual' ? 0.82 : this.diff.id === 'hard' ? 1.22 : 1) * (1 + this.sceneIndex * 0.06) * (opts.hpMul || 1);
    const hp = Math.round(cfg.hp * hpMul);
    const e = {
      id: this.nextId++, type, cfg, x, y, homeX: x, homeY: y, vx: 0, vy: 0, r: cfg.r,
      hp, maxHp: hp, t: 0, phase: Math.random() * TAU, spawnT: 0.45, flash: 0, fireT: 0.75 + Math.random() * 0.9,
      dead: false, angle: 0, score: cfg.score, baseY: y, amp: opts.amp || 70, state: 'approach', aim: 0, st: 0.75 + Math.random() * 0.35,
      inner: null, headN: 0, fireAlt: 0,
    };
    const c1 = pal[cfg.colorKey] || pal.enemy;
    e.group = this.buildEnemyMesh(type, c1, pal.gold);
    e.inner = e.group.userData.inner || null;
    e.group.position.set(x, y, 1);
    e.group.scale.setScalar(0.08);
    this.scene3.add(e.group);
    this.enemies.push(e);
    this.shockwaves.spawn(x, y, { r0: 20, r1: cfg.r * 2.6, life: 0.38, color: c1, opacity: 0.75 });
    this.particles.burst(x, y, { count: 10, colors: [c1, pal.gold], speedMin: 50, speedMax: 240, lifeMin: 0.25, lifeMax: 0.55, sizeMin: 9, sizeMax: 18 });
  }

  updateEnemies(dt) {
    const p = this.player, pal = this.scene.colors;
    if (!p) return;
    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const e = this.enemies[i];
      if (e.dead) { this.removeMesh(e.group); this.enemies.splice(i, 1); continue; }
      e.t += dt;
      e.flash = Math.max(0, e.flash - dt);
      if (e.spawnT > 0) {
        e.spawnT -= dt;
        const k = 1 - Math.max(0, e.spawnT) / 0.45;
        const s = 0.1 + 0.9 * easeOutBack(k);
        e.group.scale.setScalar(s * (1 + 0.08 * Math.sin(e.t * 30)));
        e.group.rotation.z = (1 - k) * 3.2 + e.angle;
        if (e.inner) e.inner.rotation.z += dt * 4;
        continue;
      }
      const dx = p.x - e.x, dy = p.y - e.y;
      const d = Math.hypot(dx, dy) || 1;
      const angToP = Math.atan2(dy, dx);
      switch (e.type) {
        case 'drifter': {
          const sp = e.cfg.speed * (this.sceneIndex >= 2 ? 1.08 : 1);
          e.vx += (Math.cos(angToP) * sp - e.vx) * Math.min(1, dt * 2.2);
          e.vy += (Math.sin(angToP) * sp - e.vy) * Math.min(1, dt * 2.2);
          e.x += e.vx * dt; e.y += e.vy * dt;
          e.angle = Math.atan2(e.vy, e.vx);
          e.fireT -= dt;
          if (e.fireT <= 0 && d > 50) {
            e.fireT = rand(1.75, 2.35);
            this.fan(e.x, e.y, angToP, 1, 0, 238, { r: 8.5, colors: [pal.enemy], shape: 'orb' });
            this.audio.sfx('enemy_shot');
          }
          break;
        }
        case 'orbiter': {
          const oa = e.t * 0.62 + e.phase;
          const tx = e.homeX + Math.cos(oa) * 66, ty = e.homeY + Math.sin(oa * 1.25) * 48;
          e.x += (tx - e.x) * Math.min(1, dt * 2.6);
          e.y += (ty - e.y) * Math.min(1, dt * 2.6);
          e.angle = oa;
          if (e.inner) e.inner.rotation.z += dt * 2.2;
          e.fireT -= dt;
          if (e.fireT <= 0) {
            e.fireT = 2.65;
            const n = Math.round(6 * this.diff.density);
            this.ring(e.x, e.y, n, 168, e.phase + e.t, { r: 8.5, colors: [pal.bullet2, pal.enemy], shape: 'orb' });
            this.audio.sfx('enemy_shot');
          }
          break;
        }
        case 'weaver': {
          if (!e.vx) e.vx = e.x < 0 ? 172 : -172;
          e.x += e.vx * dt;
          e.y = e.baseY + Math.sin(e.t * 2.25 + e.phase) * e.amp;
          const vy = Math.cos(e.t * 2.25 + e.phase) * 2.25 * e.amp;
          e.angle = Math.atan2(vy, e.vx);
          if (e.inner) e.inner.rotation.z += dt * 2.5;
          e.fireT -= dt;
          if (e.fireT <= 0 && e.x > -this.W / 2 + 30 && e.x < this.W / 2 - 30) {
            e.fireT = rand(1.55, 1.95);
            this.fan(e.x, e.y, angToP, 3, 0.38, 232, { r: 8.5, colors: [pal.enemy, pal.bullet2], shape: 'orb' });
            this.audio.sfx('enemy_shot');
          }
          break;
        }
        case 'splitter': {
          const sp = e.cfg.speed;
          e.vx += (Math.cos(angToP) * sp - e.vx) * Math.min(1, dt * 1.6);
          e.vy += (Math.sin(angToP) * sp - e.vy) * Math.min(1, dt * 1.6);
          e.x += e.vx * dt; e.y += e.vy * dt;
          e.angle = Math.atan2(e.vy, e.vx);
          if (e.inner) e.inner.rotation.z -= dt * 1.9;
          e.fireT -= dt;
          if (e.fireT <= 0) {
            e.fireT = rand(1.9, 2.35);
            for (let j = -1; j <= 1; j += 2) {
              this.spawnEB(e.x, e.y, angToP + j * 0.13, 236, { r: 9, color: pal.accent, shape: 'diamond' });
            }
            this.audio.sfx('enemy_shot');
          }
          break;
        }
        case 'mite': {
          const sp = e.cfg.speed;
          e.vx += (Math.cos(angToP) * sp - e.vx) * Math.min(1, dt * 3.6);
          e.vy += (Math.sin(angToP) * sp - e.vy) * Math.min(1, dt * 3.6);
          e.x += e.vx * dt; e.y += e.vy * dt;
          e.angle = Math.atan2(e.vy, e.vx);
          break;
        }
        case 'charger': {
          e.st -= dt;
          if (e.state === 'approach') {
            const sp = 165;
            e.vx += (Math.cos(angToP) * sp - e.vx) * Math.min(1, dt * 3);
            e.vy += (Math.sin(angToP) * sp - e.vy) * Math.min(1, dt * 3);
            e.x += e.vx * dt; e.y += e.vy * dt;
            e.angle = Math.atan2(e.vy, e.vx);
            if (e.st <= 0 || d < 330) {
              e.state = 'tele'; e.st = 0.62; e.vx = 0; e.vy = 0;
              e.aim = Math.atan2(p.y - e.y, p.x - e.x);
              e.angle = e.aim;
              this.audio.sfx('beam_charge');
            }
          } else if (e.state === 'tele') {
            e.angle = e.aim;
            const lx = e.x + Math.cos(e.aim) * 30, ly = e.y + Math.sin(e.aim) * 30;
            const lx2 = e.x + Math.cos(e.aim) * 860, ly2 = e.y + Math.sin(e.aim) * 860;
            this.addTelegraph(lx, ly, lx2, ly2, pal.secondary, 0.55 + 0.35 * Math.sin(e.t * 30));
            if (e.st <= 0) {
              e.state = 'dash'; e.st = 0.5;
              e.vx = Math.cos(e.aim) * 900; e.vy = Math.sin(e.aim) * 900;
              this.audio.sfx('dash');
            }
          } else if (e.state === 'dash') {
            e.x += e.vx * dt; e.y += e.vy * dt;
            if (Math.random() < dt * 60) {
              this.particles.burst(e.x - Math.cos(e.aim) * 18, e.y - Math.sin(e.aim) * 18, { count: 2, colors: [pal.secondary, pal.gold], speedMin: 20, speedMax: 120, lifeMin: 0.2, lifeMax: 0.4, sizeMin: 10, sizeMax: 20 });
            }
            if (e.st <= 0) { e.state = 'cool'; e.st = 0.5; e.vx *= 0.1; e.vy *= 0.1; }
          } else {
            e.x += e.vx * dt; e.y += e.vy * dt;
            e.vx *= Math.exp(-dt * 5); e.vy *= Math.exp(-dt * 5);
            if (e.st <= 0) { e.state = 'approach'; e.st = 1.1; e.fireT = 0; }
          }
          break;
        }
        case 'elite': {
          const tx = Math.sin(e.t * 0.55 + e.phase) * this.W * 0.2;
          const ty = e.homeY + Math.sin(e.t * 0.9) * 26;
          e.x += (tx - e.x) * Math.min(1, dt * 1.4);
          e.y += (ty - e.y) * Math.min(1, dt * 1.4);
          e.angle = Math.sin(e.t * 0.5) * 0.3;
          if (e.inner) e.inner.rotation.z += dt * 1.6;
          e.fireT -= dt;
          if (e.fireT <= 0) {
            e.fireT = 1.5;
            e.fireAlt ^= 1;
            if (e.fireAlt) {
              this.ring(e.x, e.y, Math.round(8 * this.diff.density), 170, e.t * 0.4, { r: 9, colors: [pal.gold, pal.enemy], shape: 'diamond' });
            } else {
              this.fan(e.x, e.y, angToP, 5, 0.62, 242, { r: 9, colors: [pal.enemy, pal.gold], shape: 'orb' });
            }
            this.audio.sfx('enemy_shot');
          }
          break;
        }
      }
      // 接触伤害
      const contact = e.r * 0.68 + p.r + 2;
      if (dist2(e.x, e.y, p.x, p.y) < contact * contact && p.invuln <= 0 && p.dash.t <= 0 && this.state === 'playing') {
        this.hitPlayer(e.type === 'elite' ? 20 : e.type === 'charger' ? 18 : 12, e.x, e.y);
        if (e.type === 'mite') { this.killEnemy(e, true); continue; }
        const kb = 260;
        e.vx -= Math.cos(angToP) * kb; e.vy -= Math.sin(angToP) * kb;
        e.x -= Math.cos(angToP) * 16; e.y -= Math.sin(angToP) * 16;
      }
      // 越界移除（weaver / charger 冲锋）
      if (e.x < -this.W / 2 - 150 || e.x > this.W / 2 + 150 || e.y < -this.H / 2 - 150 || e.y > this.H / 2 + 150) {
        e.dead = true;
        e.noReward = true;
      }
      // 视觉
      const sc = (1 + 0.14 * e.flash) * (e.type === 'elite' ? 1 + 0.03 * Math.sin(e.t * 5) : 1);
      e.group.scale.setScalar(sc);
      e.group.position.set(e.x, e.y, 1);
      e.group.rotation.z = e.angle;
    }
  }

  addTelegraph(x1, y1, x2, y2, color, opacity) {
    if (this.tgUsed >= this.telegraphs.length) return;
    const line = this.telegraphs[this.tgUsed++];
    const pos = line.geometry.attributes.position;
    pos.setXYZ(0, x1, y1, 0);
    pos.setXYZ(1, x2, y2, 0);
    pos.needsUpdate = true;
    line.material.color.copy(hdrColor(color, 2.2));
    line.material.opacity = opacity;
    line.visible = true;
  }

  ejectAllTelegraphs() {
    this.tgUsed = 0;
    for (const l of this.telegraphs) l.visible = false;
  }

  hideUnusedTelegraphs() {
    for (let i = this.tgUsed; i < this.telegraphs.length; i++) this.telegraphs[i].visible = false;
  }

  damageEnemy(e, dmg, hx, hy, b) {
    if (e.dead) return;
    e.hp -= dmg;
    e.flash = 0.09;
    this.addOverdrive(dmg * 0.00075);
    const w = WEAPONS[this.player.weapon];
    this.particles.burst(hx, hy, { count: 3, colors: [w.color, '#ffffff', this.scene.colors.gold], speedMin: 50, speedMax: 260, lifeMin: 0.14, lifeMax: 0.34, sizeMin: 8, sizeMax: 16, drag: 2.6 });
    this.audio.sfx('hit');
    if (e.hp <= 0) this.killEnemy(e);
  }

  killEnemy(e, silent = false) {
    if (e.dead) return;
    e.dead = true;
    const pal = this.scene.colors;
    const c1 = pal[e.cfg.colorKey] || pal.enemy;
    const big = e.type === 'elite' || e.type === 'splitter';
    this.particles.burst(e.x, e.y, { count: big ? 34 : 16, colors: [c1, pal.gold, '#ffffff', pal.secondary], speedMin: 70, speedMax: big ? 520 : 360, lifeMin: 0.3, lifeMax: 0.85, sizeMin: 12, sizeMax: big ? 32 : 24, drag: 2.1 });
    this.shockwaves.spawn(e.x, e.y, { r0: e.r * 0.6, r1: e.r * (big ? 4.6 : 3.0), life: big ? 0.55 : 0.38, color: c1, opacity: 0.8 });
    this.audio.sfx(big ? 'big_explode' : 'explode');
    this.shake = Math.max(this.shake, big ? 11 : 4.5);
    this.input.rumble(big ? 0.55 : 0.2, 0.4, big ? 160 : 60);
    if (silent || e.noReward) return;
    this.combo++;
    this.comboT = 3.6;
    this.runStats.kills++;
    this.runStats.maxCombo = Math.max(this.runStats.maxCombo, this.combo);
    const gain = Math.round(e.score * this.multi * this.diff.score);
    this.score += gain;
    this.runStats.score = this.score;
    this.addOverdrive(0.028);
    if (this.combo > 0 && this.combo % 10 === 0) {
      this.audio.sfx('combo');
      this.shockwaves.spawn(this.player.x, this.player.y, { r0: 24, r1: 130, life: 0.45, color: pal.gold, opacity: 0.6 });
      this.flash = Math.max(this.flash, 0.12);
    }
    // 掉落
    const shards = e.type === 'elite' ? 7 : e.type === 'splitter' ? 3 : e.type === 'mite' ? 1 : 1 + (Math.random() < 0.45 ? 1 : 0);
    for (let i = 0; i < shards; i++) this.spawnPickup(e.x + rand(-16, 16), e.y + rand(-16, 16), 'shard');
    const healChance = e.type === 'elite' ? 0.7 : e.type === 'splitter' ? 0.16 : 0.045;
    if (Math.random() < healChance) this.spawnPickup(e.x, e.y, 'heal');
    if (e.type === 'splitter') {
      for (let j = 0; j < 2; j++) {
        const a = rand(0, TAU);
        this.spawnEnemy('mite', clamp(e.x + Math.cos(a) * 36, -this.W / 2 + 60, this.W / 2 - 60), clamp(e.y + Math.sin(a) * 36, -this.H / 2 + 60, this.H / 2 - 60));
      }
    }
  }

  addOverdrive(v) {
    const p = this.player;
    if (!p || p.odActive > 0) return;
    const before = p.overdrive;
    p.overdrive = clamp(p.overdrive + v, 0, 1);
    if (before < 1 && p.overdrive >= 1) {
      this.audio.sfx('pickup');
      this.shockwaves.spawn(p.x, p.y, { r0: 24, r1: 120, life: 0.45, color: this.scene.colors.primary, opacity: 0.55 });
    }
  }

  graze(x, y) {
    this.runStats.grazes++;
    this.score += Math.round(18 * this.diff.score * (this.player?.odActive > 0 ? 1.5 : 1));
    this.runStats.score = this.score;
    this.comboT = Math.max(this.comboT, 0.8);
    this.addOverdrive(0.018);
    this.audio.sfx('graze');
    this.particles.burst(x, y, { count: 2, colors: ['#ffffff', this.scene.colors.gold], speedMin: 30, speedMax: 130, lifeMin: 0.15, lifeMax: 0.35, sizeMin: 8, sizeMax: 14 });
  }

  hitPlayer(dmg, sx, sy) {
    if (this.debugGod) return;
    const p = this.player;
    if (!p || this.state !== 'playing' || p.invuln > 0 || p.dash.t > 0) return;
    p.hp -= dmg * this.diff.dmg;
    this.runStats.hits++;
    this.combo = 0; this.comboT = 0;
    p.invuln = 1.35;
    this.shake = Math.max(this.shake, 18);
    this.hurtFlash = 0.85;
    this.audio.sfx('hurt');
    this.input.rumble(0.9, 0.85, 240);
    this.particles.burst(p.x, p.y, { count: 26, colors: ['#ff3d6e', '#ffffff', this.scene.colors.secondary], speedMin: 90, speedMax: 460, lifeMin: 0.3, lifeMax: 0.8, sizeMin: 12, sizeMax: 28 });
    this.shockwaves.spawn(p.x, p.y, { r0: 20, r1: 150, life: 0.45, color: '#ff3d6e', opacity: 0.85 });
    if (p.hp <= 0) {
      p.hp = 0;
      this.playerDie();
    }
  }

  playerDie() {
    if (this.state !== 'playing') return;
    this.state = 'dying';
    this.deathT = 0;
    this.timeScale = 0.3;
    const p = this.player;
    p.group.visible = false;
    this.audio.pause();
    this.audio.sfx('big_explode');
    this.input.rumble(1, 1, 650);
    this.shake = 30; this.flash = 0.35; this.hurtFlash = 1;
    const cols = ['#ffffff', this.scene.colors.primary, this.scene.colors.secondary, '#ff3d6e', this.scene.colors.gold];
    this.particles.burst(p.x, p.y, { count: 90, colors: cols, speedMin: 80, speedMax: 720, lifeMin: 0.5, lifeMax: 1.4, sizeMin: 14, sizeMax: 40, drag: 1.7 });
    for (let i = 0; i < 3; i++) this.shockwaves.spawn(p.x, p.y, { r0: 24, r1: 260 + i * 120, life: 0.7 + i * 0.2, color: cols[i + 1], opacity: 0.9, delay: i * 0.08 });
    this.runStats.time = this.runClock;
  }

  updateDying(dtRaw) {
    this.deathT += dtRaw;
    this.hurtFlash = Math.max(0, this.hurtFlash - dtRaw * 1.6);
    this.flash *= Math.exp(-dtRaw * 3.5);
    if (this.deathT > 1.15 && this.state === 'dying') {
      this.state = 'gameover';
      this.callbacks.onGameOver?.(this.buildStats());
    }
  }

  buildStats() {
    const st = this.runStats;
    const acc = st.shots > 0 ? Math.min(1, st.hitsShot / st.shots) : 0;
    return {
      score: this.score, kills: st.kills, grazes: st.grazes, maxCombo: st.maxCombo, hits: st.hits,
      time: this.runClock, stages: this.stagesCleared, accuracy: acc, difficulty: this.diff.id,
      mode: this.mode, sceneIndex: this.sceneIndex, sceneName: this.scene.name,
    };
  }

  // ══════════════════════ 敌方子弹 / 光柱 / 预警区 / 拾取物 ══════════════════════
  updatePlayerBullets(dt) {
    const arr = this.playerBullets, W = this.W, H = this.H;
    for (let i = arr.length - 1; i >= 0; i--) {
      const b = arr[i];
      b.age += dt;
      b.x += b.vx * dt; b.y += b.vy * dt;
      b.life -= dt;
      if (b.life <= 0 || Math.abs(b.x) > W / 2 + 50 || Math.abs(b.y) > H / 2 + 50) {
        arr[i] = arr[arr.length - 1]; arr.pop(); continue;
      }
      let removed = false;
      for (const e of this.enemies) {
        if (e.dead || e.spawnT > 0) continue;
        if (b.hit.has(e.id)) continue;
        const rr = b.r + e.r * 0.84;
        if (dist2(b.x, b.y, e.x, e.y) < rr * rr) {
          b.hit.add(e.id);
          if (!b.counted) { b.counted = true; this.runStats.hitsShot++; }
          this.damageEnemy(e, b.dmg, (b.x + e.x) / 2, (b.y + e.y) / 2, b);
          b.pierce--;
          if (b.pierce < 0) { removed = true; arr[i] = arr[arr.length - 1]; arr.pop(); break; }
        }
      }
      if (removed) continue;
      const bs = this.boss;
      if (bs && bs.active && !bs.entering && !bs.dying && bs.invuln <= 0) {
        const rr = b.r + bs.r * 0.82;
        if (dist2(b.x, b.y, bs.x, bs.y) < rr * rr) {
          if (!b.counted) { b.counted = true; this.runStats.hitsShot++; }
          this.damageBoss(b.dmg, b.x, b.y);
          b.pierce--;
          if (b.pierce < 0) { arr[i] = arr[arr.length - 1]; arr.pop(); }
        }
      }
    }
  }

  updateEnemyBullets(dt) {
    const arr = this.enemyBullets;
    const p = this.player;
    const bx = this.W / 2 - 24, by = this.H / 2 - 24;
    const hitR = p.r;
    for (let i = arr.length - 1; i >= 0; i--) {
      const b = arr[i];
      if (b.dead) { arr[i] = arr[arr.length - 1]; arr.pop(); continue; }
      b.age += dt;
      if (b.curve) {
        const a = b.curve * dt, cs = Math.cos(a), sn = Math.sin(a);
        const nvx = b.vx * cs - b.vy * sn, nvy = b.vx * sn + b.vy * cs;
        b.vx = nvx; b.vy = nvy;
      }
      if (b.accel) {
        const sp = Math.hypot(b.vx, b.vy) || 1;
        const nsp = Math.max(40, sp + b.accel * dt);
        b.vx = (b.vx / sp) * nsp; b.vy = (b.vy / sp) * nsp;
      }
      b.x += b.vx * dt; b.y += b.vy * dt;
      b.life -= dt;
      if (b.life <= 0) { arr[i] = arr[arr.length - 1]; arr.pop(); continue; }
      // 反弹
      if (b.bounce > 0) {
        if (b.x < -bx && b.vx < 0) { b.x = -bx; b.vx = -b.vx; b.bounce--; this.bounceFx(b); }
        else if (b.x > bx && b.vx > 0) { b.x = bx; b.vx = -b.vx; b.bounce--; this.bounceFx(b); }
        if (b.y < -by && b.vy < 0) { b.y = -by; b.vy = -b.vy; b.bounce--; this.bounceFx(b); }
        else if (b.y > by && b.vy > 0) { b.y = by; b.vy = -b.vy; b.bounce--; this.bounceFx(b); }
      } else if (Math.abs(b.x) > this.W / 2 + 80 || Math.abs(b.y) > this.H / 2 + 90) {
        arr[i] = arr[arr.length - 1]; arr.pop(); continue;
      }
      // 与玩家碰撞
      const d2 = dist2(b.x, b.y, p.x, p.y);
      const hr = b.r * 0.56 + hitR;
      if (d2 < hr * hr) {
        if (p.invuln <= 0 && p.dash.t <= 0 && this.state === 'playing') {
          this.hitPlayer(b.r >= 12 ? 15 : 10, b.x, b.y);
          arr[i] = arr[arr.length - 1]; arr.pop();
          continue;
        }
      } else if (!b.grazed && p.invuln <= 0 && d2 < (b.r + 34) * (b.r + 34)) {
        b.grazed = true;
        this.graze(b.x, b.y);
      }
    }
  }

  /** 清场：把当前全部敌方弹幕化为光屑并清空（Boss 登场等场合使用） */
  cancelEnemyBullets() {
    for (const b of this.enemyBullets) {
      if (Math.random() < 0.3) {
        this.particles.burst(b.x, b.y, {
          count: 1, colors: [this.scene.colors.bullet2 || this.scene.colors.enemy, '#ffffff'],
          speedMin: 20, speedMax: 130, lifeMin: 0.18, lifeMax: 0.5, sizeMin: 6, sizeMax: 14,
        });
      }
    }
    this.enemyBullets.length = 0;
  }

  bounceFx(b) {
    this.particles.burst(b.x, b.y, { count: 3, colors: ['#ffffff'], speedMin: 30, speedMax: 140, lifeMin: 0.12, lifeMax: 0.3, sizeMin: 8, sizeMax: 14 });
  }

  updatePickups(dt) {
    const p = this.player, pal = this.scene.colors;
    for (let i = this.pickups.length - 1; i >= 0; i--) {
      const k = this.pickups[i];
      k.age += dt;
      const dx = p.x - k.x, dy = p.y - k.y;
      const d = Math.hypot(dx, dy) || 1;
      if (d < 230) {
        const pull = (1 - d / 230) * 1500 + 240;
        k.vx += (dx / d) * pull * dt;
        k.vy += (dy / d) * pull * dt;
      }
      k.vx *= Math.exp(-dt * 1.6); k.vy *= Math.exp(-dt * 1.6);
      k.x += k.vx * dt; k.y += k.vy * dt;
      k.x = clamp(k.x, -this.W / 2 + 24, this.W / 2 - 24);
      k.y = clamp(k.y, -this.H / 2 + 24, this.H / 2 - 24);
      k.group.position.set(k.x, k.y, 3);
      k.group.rotation.z += dt * 2.4;
      const s = k.kind === 'heal' ? 1 + 0.1 * Math.sin(k.age * 6) : 1;
      k.group.scale.setScalar(s);
      if (d < (k.kind === 'heal' ? 40 : 34)) {
        this.collectPickup(k, i);
        continue;
      }
      if (k.age > (k.kind === 'heal' ? 16 : 12)) {
        this.removeMesh(k.group);
        this.pickups.splice(i, 1);
      }
    }
  }

  collectPickup(k, index) {
    const p = this.player, pal = this.scene.colors;
    if (index !== undefined) {
      this.removeMesh(k.group);
      this.pickups.splice(index, 1);
    }
    if (k.kind === 'heal') {
      p.hp = Math.min(p.maxHp, p.hp + 14);
      this.audio.sfx('heal');
      this.particles.burst(p.x, p.y, { count: 18, colors: [pal.heal, '#ffffff'], speedMin: 30, speedMax: 200, lifeMin: 0.3, lifeMax: 0.7, sizeMin: 12, sizeMax: 24 });
      this.shockwaves.spawn(p.x, p.y, { r0: 20, r1: 110, life: 0.4, color: pal.heal, opacity: 0.8 });
    } else {
      this.score += Math.round(45 * this.diff.score * (p.odActive > 0 ? 1.5 : 1));
      this.runStats.score = this.score;
      this.addOverdrive(0.03);
      this.audio.sfx('pickup');
      this.particles.burst(k.x, k.y, { count: 4, colors: [pal.gold, '#ffffff'], speedMin: 30, speedMax: 140, lifeMin: 0.15, lifeMax: 0.35, sizeMin: 8, sizeMax: 16 });
    }
  }

  spawnPickup(x, y, kind = 'shard') {
    const pal = this.scene.colors;
    const g = new THREE.Group();
    if (kind === 'heal') {
      const plus = [[-7, -20], [7, -20], [7, -7], [20, -7], [20, 7], [7, 7], [7, 20], [-7, 20], [-7, 7], [-20, 7], [-20, -7], [-7, -7]];
      const shape = this.neonShape(plus, pal.heal, '#ffffff', { fillMult: 1.9, fillOpacity: 0.85, additiveFill: true, outlineWidth: 2.2, outlineMult: 2.1 });
      g.add(shape);
      g.add(this.makeGlowSprite(pal.heal, 86, 0.55, this.tex.orb, 1.5));
    } else {
      const shape = this.neonShape([[13, 0], [0, 8], [-13, 0], [0, -8]], pal.gold, '#ffffff', { fillMult: 1.8, fillOpacity: 0.8, additiveFill: true, outlineWidth: 2.0, outlineMult: 2.1 });
      g.add(shape);
      g.add(this.makeGlowSprite(pal.gold, 46, 0.45, this.tex.orb, 1.5));
    }
    g.traverse((o) => { if (o.isMesh || o.isSprite) o.renderOrder = 7; });
    g.position.set(x, y, 3);
    const a = rand(0, TAU), sp = rand(60, 180);
    this.pickupGroup.add(g);
    this.pickups.push({
      x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp + 40, kind, group: g, age: 0, spin: rand(-3, 3),
    });
  }

  collectAllPickups() {
    for (let i = this.pickups.length - 1; i >= 0; i--) this.collectPickup(this.pickups[i], i);
  }

  // ══════════════════════ 预警区（陨火 / 爆炸圈） ══════════════════════
  spawnZone(x, y, r, delay, opts = {}) {
    if (this.zones.length >= 12) return;
    const pal = this.scene.colors;
    const color = opts.color || pal.secondary;
    const g = new THREE.Group();
    const fill = new THREE.Mesh(
      new THREE.CircleGeometry(1, 48),
      new THREE.MeshBasicMaterial({ color: hdrColor(color, 1.5), transparent: true, opacity: 0.14, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }),
    );
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.9, 1.0, 64),
      new THREE.MeshBasicMaterial({ color: hdrColor(color, 2.1), transparent: true, opacity: 0.9, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, side: THREE.DoubleSide }),
    );
    const ring2 = new THREE.Mesh(
      new THREE.RingGeometry(0.62, 0.65, 64),
      new THREE.MeshBasicMaterial({ color: hdrColor(opts.color2 || pal.gold, 2.0), transparent: true, opacity: 0.6, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, side: THREE.DoubleSide }),
    );
    fill.renderOrder = 43; ring.renderOrder = 44; ring2.renderOrder = 44;
    g.add(fill, ring, ring2);
    g.position.set(x, y, 0);
    g.scale.setScalar(r);
    this.zoneGroup.add(g);
    this.zones.push({
      x, y, r, delay: delay, total: delay, age: 0, group: g, color, color2: opts.color2 || pal.gold,
      fill: fill.material, ring: ring.material, ring2: ring2.material,
      count: opts.bullets ?? 11, speed: opts.bulletSpeed ?? 210, dmg: opts.dmg ?? 18, shape: opts.shape || 'orb',
    });
    this.shockwaves.spawn(x, y, { r0: r * 1.2, r1: r, life: 0.25, color, opacity: 0.5 });
  }

  updateZones(dt) {
    for (let i = this.zones.length - 1; i >= 0; i--) {
      const z = this.zones[i];
      z.age += dt;
      z.delay -= dt;
      const k = clamp(1 - z.delay / z.total, 0, 1);
      z.ring.opacity = 0.55 + 0.45 * Math.abs(Math.sin(z.age * 14));
      z.ring2.opacity = 0.25 + 0.7 * k;
      z.fill.opacity = 0.10 + 0.16 * k + 0.05 * Math.sin(z.age * 22);
      const inner = z.group.children[2];
      inner.scale.setScalar(1 - 0.34 * (1 - k));
      if (z.delay <= 0) {
        this.removeMesh(z.group);
        this.zones.splice(i, 1);
        this.explodeZone(z);
      }
    }
  }

  explodeZone(z) {
    const pal = this.scene.colors;
    const n = Math.round(z.count * this.diff.density);
    this.ring(z.x, z.y, n, z.speed, rand(0, TAU), { r: 9.5, colors: [z.color2, z.color], shape: z.shape });
    this.shockwaves.spawn(z.x, z.y, { r0: z.r * 0.3, r1: z.r * 1.25, life: 0.45, color: z.color2, opacity: 0.85 });
    this.shockwaves.spawn(z.x, z.y, { r0: z.r * 0.2, r1: z.r, life: 0.35, color: z.color, opacity: 0.8 });
    this.particles.burst(z.x, z.y, { count: 22, colors: [z.color2, z.color, '#ffffff'], speedMin: 80, speedMax: 420, lifeMin: 0.25, lifeMax: 0.7, sizeMin: 12, sizeMax: 26 });
    this.audio.sfx('explode');
    this.shake = Math.max(this.shake, 7);
    const p = this.player;
    if (p && dist2(p.x, p.y, z.x, z.y) < (z.r + p.r) * (z.r + p.r)) this.hitPlayer(z.dmg, z.x, z.y);
  }

  // ══════════════════════ Boss 战 ══════════════════════
  startBoss() {
    // 清场：残余敌人与小怪弹幕转化为光屑
    for (const e of this.enemies) {
      if (!e.dead) {
        this.particles.burst(e.x, e.y, { count: 10, colors: [this.scene.colors.enemy, this.scene.colors.gold], speedMin: 40, speedMax: 240, lifeMin: 0.25, lifeMax: 0.6, sizeMin: 10, sizeMax: 20 });
        this.removeMesh(e.group);
      }
    }
    this.enemies.length = 0;
    this.pendingSpawns.length = 0;
    this.cancelEnemyBullets();
    for (let i = this.zones.length - 1; i >= 0; i--) { this.removeMesh(this.zones[i].group); }
    this.zones.length = 0;
    this.disposeBoss();

    const def = this.scene.boss;
    const hp = Math.round(def.hp * this.diff.hp * (this.mode === 'boss' ? 0.92 : 1));
    const baseY = 248;
    const b = {
      def, key: def.key, x: 0, y: this.H / 2 + 260, baseY, r: def.radius,
      hp, maxHp: hp, hpDelayed: hp, phase: 1,
      age: 0, active: false, entering: true, enterT: 0, enterDur: 2.35, invuln: 2.4, dying: false, dyingT: 0,
      pauseT: 0, attack: '', patIdx: 0, attackT: 0, timers: {}, spiral: 0, ringN: 0, wallN: 0, headN: 0, beamN: 0,
      beamCharged: false, beamFired: false, beamBase: undefined, flash: 0, explodeT: 0, group: null, parts: null,
    };
    this.boss = b;
    this.buildBossMesh(b);
    this.audio.sfx('boss_warn');
    this.shockwaves.spawn(b.x, 300 + 260, { r0: 40, r1: 380, life: 0.9, color: def.color, opacity: 0.6 });
    this.flash = Math.max(this.flash, 0.28);
  }

buildBossMesh(b) {
    this.disposeGroup(this.bossGroup);
    // disposeBoss() 会把 bossGroup 从场景上摘下；再次开战时必须挂回场景，否则重建的首领不会显示
    if (!this.bossGroup.parent) this.scene3.add(this.bossGroup);
    const def = b.def, R = b.r, pal = this.scene.colors;
    const c1 = def.color, c2 = def.color2, c3 = pal.gold || pal.accent;
    const group = new THREE.Group();
    const root = new THREE.Group();
    group.add(root);
    group.add(this.makeGlowSprite(c1, R * 3.6, 0.1, this.tex.orb, 1.1));
    group.add(this.makeGlowSprite(c2, R * 2.3, 0.08, this.tex.orb, 1.05));
    const parts = { key: def.key, glowPulse: [], ptBase: 0 };
    const glowPulse = parts.glowPulse;
    // 自发光强度系数：HDR 2+ 直接进泛光会糊成白团，乘 0.58 后彩度与立体切面都能保留
    const GLOW_K = 0.42;
    /** 高亮自发光实体材质工厂：登记到 glowPulse，随节拍统一呼吸 */
    const glowM = (hex, mult) => { const m = this.glowSolidMat(hex, mult * GLOW_K); glowPulse.push(m); return m; };
    let ptLight = null;

    if (def.key === 'astral') {
      // ── 星环守望者：金属球体巨眼（可转动虹膜/瞳孔）+ 三重倾斜陀螺星环 + 八面体星钻节点 ──
      const armor = this.solidMat('#1c3f9e', { metalness: 0.7, roughness: 0.32, emissive: c1, emissiveIntensity: 0.14 });
      const trim = this.solidMat('#bfe4ff', { metalness: 0.8, roughness: 0.22, emissive: c1, emissiveIntensity: 0.18 });
      const dark = this.solidMat('#050b1c', { metalness: 0.6, roughness: 0.5, emissive: c1, emissiveIntensity: 0.1 });
      const gA = glowM(c1, 1.55), gB = glowM(c2, 1.45), gW = glowM('#eaf6ff', 1.7), gG = glowM(c3, 1.6);

      // 眼球总成
      const eye = new THREE.Group();
      const ball = this.solidMesh(new THREE.SphereGeometry(R * 0.60, 56, 36), armor);
      ball.scale.set(1, 1, 0.62);
      eye.add(ball);
      eye.add(this.solidMesh(new THREE.TorusGeometry(R * 0.60, R * 0.055, 16, 72), trim));
      // 眼睑外圈铆钉（小八面体）
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * TAU + 0.2;
        const bolt = this.solidMesh(new THREE.OctahedronGeometry(R * 0.06, 0), trim, Math.cos(a) * R * 0.60, Math.sin(a) * R * 0.60, R * 0.055);
        bolt.rotation.z = a;
        eye.add(bolt);
      }
      // 可转动的虹膜 / 瞳孔（整体朝玩家偏移）
      const gaze = new THREE.Group();
      const iris = this.solidMesh(new THREE.SphereGeometry(R * 0.25, 44, 28), gA, 0, 0, R * 0.315);
      iris.scale.set(1, 1, 0.38);
      const irisRing = this.solidMesh(new THREE.TorusGeometry(R * 0.255, R * 0.022, 12, 56), gW, 0, 0, R * 0.365);
      const pupil = this.solidMesh(new THREE.SphereGeometry(R * 0.105, 28, 18), dark, 0, 0, R * 0.395);
      pupil.scale.set(0.42, 1, 0.3);
      gaze.add(iris, irisRing, pupil);
      eye.add(gaze);
      const shine = this.solidMesh(new THREE.SphereGeometry(R * 0.04, 16, 12), trim, -R * 0.36, R * 0.3, R * 0.24);
      shine.scale.set(1, 0.7, 0.5);
      eye.add(shine);
      root.add(eye);

      // 外层星环（倾斜轨道 + 旋转）：圆环 + 三枚八面体星钻
      const ringA = new THREE.Group();
      ringA.add(new THREE.Mesh(new THREE.TorusGeometry(R * 1.10, R * 0.045, 16, 96), trim));
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * TAU + 0.4;
        const px = Math.cos(a) * R * 1.10, py = Math.sin(a) * R * 1.10;
        const node = new THREE.Group();
        const gem = new THREE.Mesh(new THREE.OctahedronGeometry(R * 0.16, 0), gA);
        gem.scale.set(1, 1.4, 1);
        const collar = new THREE.Mesh(new THREE.TorusGeometry(R * 0.17, R * 0.025, 8, 20), dark);
        collar.rotation.x = Math.PI / 2;
        node.add(gem, collar);
        node.position.set(px, py, 0);
        node.rotation.z = a;
        ringA.add(node);
        const sp = this.makeGlowSprite(c1, R * 0.55, 0.26, this.tex.orb, 1.15);
        sp.position.set(px, py, 0);
        ringA.add(sp);
      }
      const holdA = new THREE.Group();
      holdA.rotation.set(1.02, 0.22, 0.3);
      holdA.add(ringA);
      root.add(holdA);

      // 中层星环（反向倾斜 + 三段发光弧）
      const ringB = new THREE.Group();
      for (let i = 0; i < 3; i++) {
        const arc = new THREE.Mesh(new THREE.TorusGeometry(R * 0.86, R * 0.032, 12, 40, 1.15), gB);
        arc.rotation.z = i * (TAU / 3) + 0.18;
        ringB.add(arc);
      }
      const holdB = new THREE.Group();
      holdB.rotation.set(-0.92, -0.32, 0);
      holdB.add(ringB);
      root.add(holdB);

      // 内层金环（大角度倾斜：与眼球前后穿插，强调遮挡关系）
      const ringC = new THREE.Group();
      ringC.add(new THREE.Mesh(new THREE.TorusGeometry(R * 0.52, R * 0.026, 10, 72), gG));
      const holdC = new THREE.Group();
      holdC.rotation.set(1.32, 0.55, 0.1);
      holdC.add(ringC);
      root.add(holdC);

      ptLight = new THREE.PointLight(new THREE.Color(c1), 700, R * 6, 2);
      ptLight.position.set(0, 0, R * 0.9);
      root.add(ptLight);
      parts.eye = eye; parts.gaze = gaze; parts.iris = iris; parts.ringA = ringA; parts.ringB = ringB; parts.ringC = ringC;
    } else if (def.key === 'solar') {
      // ── 日冕巨像：七棱胸甲巨人（熔金之心 / 日冕尖冠 / 肩甲熔岩巨拳）+ 旋转日冕尖刺 + 倾斜日冕环 ──
      const bronze = this.solidMat('#b8561c', { metalness: 0.7, roughness: 0.34, emissive: c2, emissiveIntensity: 0.14 });
      const iron = this.solidMat('#3a1c14', { metalness: 0.7, roughness: 0.46, emissive: c1, emissiveIntensity: 0.06 });
      const goldM = this.solidMat('#ffc65a', { metalness: 0.8, roughness: 0.22, emissive: c1, emissiveIntensity: 0.16 });
      const gLava = glowM(c1, 1.55), gHot = glowM('#ffe7a8', 1.75), gEmber = glowM(c2, 1.5);

      const colossus = new THREE.Group();
      // 躯干（七棱柱：上窄下宽）+ 腰甲
      const torso = this.solidMesh(new THREE.CylinderGeometry(R * 0.44, R * 0.68, R * 0.84, 7, 1), bronze, 0, -R * 0.42, 0);
      torso.rotation.y = Math.PI / 7;
      colossus.add(torso);
      colossus.add(this.solidMesh(new THREE.CylinderGeometry(R * 0.70, R * 0.5, R * 0.2, 9, 1), iron, 0, -R * 0.93, 0));
      // 左右胸甲护板（压扁八面体）+ 熔金铆钉
      for (const sgn of [-1, 1]) {
        const chest = this.solidMesh(new THREE.OctahedronGeometry(R * 0.3, 0), bronze, sgn * R * 0.34, -R * 0.12, R * 0.24);
        chest.scale.set(0.9, 0.78, 0.45);
        chest.rotation.z = sgn * 0.25;
        colossus.add(chest);
        colossus.add(this.solidMesh(new THREE.OctahedronGeometry(R * 0.07, 0), gEmber, sgn * R * 0.34, -R * 0.12, R * 0.4));
      }
      // 熔金之心
      const core = new THREE.Group();
      core.position.set(0, -R * 0.34, R * 0.4);
      const orb = new THREE.Mesh(new THREE.IcosahedronGeometry(R * 0.25, 1), gLava);
      const hot = new THREE.Mesh(new THREE.SphereGeometry(R * 0.14, 24, 16), gHot);
      const cage = new THREE.Mesh(new THREE.TorusGeometry(R * 0.29, R * 0.028, 10, 40), goldM);
      cage.rotation.x = 1.05;
      core.add(orb, hot, cage);
      colossus.add(core);
      // 头：多面体头颅 + 发光目镜 + 日冕尖冠
      const head = new THREE.Group();
      head.position.set(0, R * 0.56, 0);
      const skull = this.solidMesh(new THREE.IcosahedronGeometry(R * 0.26, 0), bronze);
      skull.scale.set(1, 1.05, 0.92);
      head.add(skull);
      head.add(this.solidMesh(new THREE.BoxGeometry(R * 0.32, R * 0.06, R * 0.1), gHot, 0, R * 0.015, R * 0.22));
      for (let i = 0; i < 7; i++) {
        const a = -Math.PI * 0.93 + (i / 6) * Math.PI * 0.86; // 上半弧
        const len = R * (0.30 + 0.10 * Math.sin(i * 1.9 + 0.4));
        const rad = R * 0.26 + len * 0.45;
        const spike = this.solidMesh(new THREE.ConeGeometry(R * 0.06, len, 4), goldM, Math.cos(a) * rad, R * 0.02 + Math.sin(a) * rad, 0, 0, 0, a - Math.PI / 2);
        head.add(spike);
      }
      colossus.add(head);
      // 肩甲 + 上臂 + 熔岩巨拳
      const fists = new THREE.Group();
      for (const sgn of [-1, 1]) {
        const pauldron = this.solidMesh(new THREE.DodecahedronGeometry(R * 0.25, 0), bronze, sgn * R * 0.74, R * 0.04, 0);
        pauldron.rotation.z = sgn * 0.3;
        colossus.add(pauldron);
        colossus.add(this.solidMesh(new THREE.OctahedronGeometry(R * 0.1, 0), gEmber, sgn * R * 0.78, R * 0.16, R * 0.14));
        colossus.add(this.solidMesh(new THREE.CylinderGeometry(R * 0.14, R * 0.18, R * 0.62, 6, 1), iron, sgn * R * 0.9, -R * 0.42, 0.02, 0, 0, sgn * 0.32));
        const fist = new THREE.Group();
        fist.position.set(sgn * R * 1.02, -R * 0.84, R * 0.05);
        fist.add(new THREE.Mesh(new THREE.DodecahedronGeometry(R * 0.22, 0), iron));
        const knuckle = new THREE.Mesh(new THREE.OctahedronGeometry(R * 0.12, 0), gLava);
        knuckle.position.z = R * 0.14;
        fist.add(knuckle);
        colossus.add(fist);
        fists.add(fist);
      }
      root.add(colossus);

      // 背后日冕尖刺环（旋转 + 随节拍膨胀）
      const flares = new THREE.Group();
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * TAU;
        const len = R * (0.34 + 0.14 * (i % 2));
        const spike = new THREE.Mesh(new THREE.ConeGeometry(R * 0.085, len, 4), i % 2 ? gEmber : goldM);
        spike.position.set(Math.cos(a) * (R * 0.8 + len * 0.42), Math.sin(a) * (R * 0.8 + len * 0.42), -R * 0.18);
        spike.rotation.z = a - Math.PI / 2;
        flares.add(spike);
      }
      root.add(flares);

      // 倾斜日冕环：外环（整环 + 两段镀金粗节）+ 内弧
      const ringA = new THREE.Group();
      ringA.add(new THREE.Mesh(new THREE.TorusGeometry(R * 1.2, R * 0.05, 14, 96), gLava));
      for (let i = 0; i < 2; i++) {
        const seg = new THREE.Mesh(new THREE.TorusGeometry(R * 1.2, R * 0.085, 10, 24, 0.55), goldM);
        seg.rotation.z = i * Math.PI + 0.5;
        ringA.add(seg);
      }
      const holdA = new THREE.Group();
      holdA.rotation.set(-1.0, 0.3, 0.15);
      holdA.add(ringA);
      root.add(holdA);
      const arcsA = new THREE.Group();
      for (let i = 0; i < 2; i++) {
        const arc = new THREE.Mesh(new THREE.TorusGeometry(R * 0.92, R * 0.035, 10, 40, 1.2), gEmber);
        arc.rotation.z = i * Math.PI + 0.25;
        arcsA.add(arc);
      }
      const holdArcs = new THREE.Group();
      holdArcs.rotation.set(-0.98, -0.24, 0);
      holdArcs.add(arcsA);
      root.add(holdArcs);

      // 环绕的熔核碎片（倾斜轨道上的三枚八面体晶体）
      const shards = new THREE.Group();
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * TAU + 0.5;
        const shard = new THREE.Mesh(new THREE.OctahedronGeometry(R * 0.19, 0), i % 2 ? gLava : gEmber);
        shard.position.set(Math.cos(a) * R * 1.34, Math.sin(a) * R * 1.34, 0);
        shard.scale.set(0.8, 1.5, 0.8);
        shard.rotation.z = a;
        shards.add(shard);
      }
      const holdShards = new THREE.Group();
      holdShards.rotation.set(0.5, 0.55, 0);
      holdShards.add(shards);
      root.add(holdShards);

      ptLight = new THREE.PointLight(new THREE.Color(c1), 760, R * 6.5, 2);
      ptLight.position.set(0, -R * 0.3, R * 0.85);
      root.add(ptLight);
      parts.colossus = colossus; parts.core = core; parts.orb = orb; parts.head = head; parts.fists = fists;
      parts.flares = flares; parts.ringA = ringA; parts.arcsA = arcsA; parts.shards = shards;
    } else if (def.key === 'neon') {
      // ── 霓虹九头蛇：六棱核心 + 六条立体蛇颈（管状几何）+ 四棱锥蛇首 + 倾斜光栅环 ──
      const plate = this.solidMat('#1a1048', { metalness: 0.84, roughness: 0.3, emissive: c1, emissiveIntensity: 0.2 });
      const plate2 = this.solidMat('#241257', { metalness: 0.78, roughness: 0.36, emissive: c2, emissiveIntensity: 0.22 });
      const chrome = this.solidMat('#cbd6ff', { metalness: 0.95, roughness: 0.16, emissive: c2, emissiveIntensity: 0.28 });
      const gM = glowM(c1, 2.25), gC = glowM(c2, 2.25), gL = glowM(c3, 2.2), gW = glowM('#eaf6ff', 1.7);

      // 六棱柱核心（正对镜头）
      const core = new THREE.Group();
      const hexBody = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.5, R * 0.56, R * 0.42, 6), plate);
      hexBody.rotation.x = Math.PI / 2;
      core.add(hexBody);
      const hexFace = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.34, R * 0.34, R * 0.06, 6), gM);
      hexFace.rotation.x = Math.PI / 2; hexFace.position.z = R * 0.22;
      const hexCap = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.16, R * 0.16, R * 0.08, 6), chrome);
      hexCap.rotation.x = Math.PI / 2; hexCap.position.z = R * 0.27;
      const coreOrb = new THREE.Mesh(new THREE.IcosahedronGeometry(R * 0.2, 1), gC);
      coreOrb.position.z = R * 0.3;
      core.add(hexFace, hexCap, coreOrb);
      root.add(core);

      // 六条蛇颈 + 蛇首（各自一组，便于独立摆动）
      const heads = new THREE.Group();
      const necks = [];
      const hGlow = [gM, gC, gL, gM, gC, gL];
      const hHex = [c1, c2, c3, c1, c2, c3];
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * TAU + Math.PI / 6;
        const g = new THREE.Group();
        g.rotation.z = a;
        const pts = [];
        for (let k = 0; k <= 6; k++) {
          const f = k / 6;
          const rr = R * (0.42 + f * 0.82);
          const sway = Math.sin(f * Math.PI) * R * 0.16 * (i % 2 ? 1 : -1);
          pts.push(new THREE.Vector3(rr, sway, Math.sin(f * Math.PI) * R * 0.1));
        }
        const curve = new THREE.CatmullRomCurve3(pts);
        g.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 28, R * 0.062, 10, false), i % 2 ? plate2 : plate));
        // 颈部背脊发光条
        const ridge = new THREE.Mesh(new THREE.TubeGeometry(curve, 20, R * 0.022, 6, false), hGlow[i]);
        ridge.position.z = R * 0.055;
        g.add(ridge);
        // 蛇首：四棱锥长吻 + 铬合金下颚 + 头冠 + 双眼
        const hp = pts[6];
        const head = new THREE.Group();
        head.position.copy(hp);
        const snout = new THREE.Mesh(new THREE.ConeGeometry(R * 0.17, R * 0.46, 4), i % 2 ? plate2 : plate);
        snout.rotation.z = -Math.PI / 2;
        snout.position.x = R * 0.16;
        head.add(snout);
        const jaw = new THREE.Mesh(new THREE.BoxGeometry(R * 0.24, R * 0.09, R * 0.2), chrome);
        jaw.position.set(R * 0.08, -R * 0.1, R * 0.02);
        head.add(jaw);
        const crest = new THREE.Mesh(new THREE.ConeGeometry(R * 0.07, R * 0.26, 4), hGlow[i]);
        crest.position.set(-R * 0.12, R * 0.1, 0);
        crest.rotation.z = 0.9;
        head.add(crest);
        for (const sy of [-1, 1]) {
          const eye = new THREE.Mesh(new THREE.SphereGeometry(R * 0.04, 12, 10), gW);
          eye.position.set(R * 0.06, R * 0.02, sy * R * 0.115);
          head.add(eye);
        }
        g.add(head);
        const sp = this.makeGlowSprite(hHex[i], R * 0.6, 0.26, this.tex.orb, 1.15);
        sp.position.copy(hp);
        g.add(sp);
        heads.add(g);
        necks.push(g);
      }
      root.add(heads);

      // 倾斜光栅环（外环三段弧 + 内环镀铬整环带光针）
      const ringA = new THREE.Group();
      for (let i = 0; i < 3; i++) {
        const arc = new THREE.Mesh(new THREE.TorusGeometry(R * 1.12, R * 0.036, 12, 44, 1.5), i % 2 ? gC : gM);
        arc.rotation.z = i * (TAU / 3) + 0.1;
        ringA.add(arc);
      }
      const holdA = new THREE.Group();
      holdA.rotation.set(1.05, 0.26, 0.12);
      holdA.add(ringA);
      root.add(holdA);
      const ringB = new THREE.Group();
      ringB.add(new THREE.Mesh(new THREE.TorusGeometry(R * 0.86, R * 0.03, 10, 80), chrome));
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * TAU;
        const pin = new THREE.Mesh(new THREE.BoxGeometry(R * 0.05, R * 0.16, R * 0.05), gL);
        pin.position.set(Math.cos(a) * R * 0.86, Math.sin(a) * R * 0.86, 0);
        pin.rotation.z = a;
        ringB.add(pin);
      }
      const holdB = new THREE.Group();
      holdB.rotation.set(-0.96, -0.3, 0);
      holdB.add(ringB);
      root.add(holdB);

      ptLight = new THREE.PointLight(new THREE.Color(c1), 700, R * 6, 2);
      ptLight.position.set(0, 0, R * 0.9);
      root.add(ptLight);
      parts.core = core; parts.coreOrb = coreOrb; parts.heads = heads; parts.necks = necks; parts.ringA = ringA; parts.ringB = ringB;
    } else {
      // ── 棱镜圣母：八面体棱晶核心 + 两层立体棱瓣（四棱锥晶簇）+ 萼叶 + 倾斜光环 ──
      const crystalA = this.solidMat('#0f8f70', { metalness: 0.42, roughness: 0.14, emissive: c1, emissiveIntensity: 0.14 });
      const crystalB = this.solidMat('#7fae3c', { metalness: 0.42, roughness: 0.16, emissive: c2, emissiveIntensity: 0.12 });
      const crystalC = this.solidMat('#c4862c', { metalness: 0.5, roughness: 0.18, emissive: c3, emissiveIntensity: 0.13 });
      const leaf = this.solidMat('#0a3b2e', { metalness: 0.55, roughness: 0.42, emissive: c1, emissiveIntensity: 0.08 });
      const gG = glowM(c1, 1.15), gP = glowM(c2, 1.0), gY = glowM(c3, 1.0), gW = glowM('#eaf6ff', 1.5);

      // 核心棱晶
      const core = new THREE.Group();
      const octa = new THREE.Mesh(new THREE.OctahedronGeometry(R * 0.38, 0), crystalA);
      octa.scale.set(0.86, 1.3, 0.86);
      const octaIn = new THREE.Mesh(new THREE.OctahedronGeometry(R * 0.17, 0), gG);
      octaIn.scale.set(0.8, 1.35, 0.8);
      const orb = new THREE.Mesh(new THREE.IcosahedronGeometry(R * 0.1, 1), gY);
      orb.position.z = R * 0.2;
      core.add(octa, octaIn, orb);
      root.add(core);

      // 外层大棱瓣（8 片四棱锥晶瓣：瓣尖朝前倾斜，产生立体透视）
      const petalsA = new THREE.Group();
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * TAU;
        const petal = new THREE.Group();
        petal.rotation.z = a;
        const spike = new THREE.Mesh(new THREE.ConeGeometry(R * 0.16, R * 0.76, 4), i % 2 ? crystalB : crystalA);
        spike.position.set(0, R * 0.62, R * 0.04);
        spike.rotation.x = 0.28;
        petal.add(spike);
        const vein = new THREE.Mesh(new THREE.OctahedronGeometry(R * 0.05, 0), i % 2 ? gP : gG);
        vein.position.set(0, R * 0.3, R * 0.12);
        petal.add(vein);
        petalsA.add(petal);
      }
      // 内层小棱瓣（交错角度，偏暖色，前倾更大）
      const petalsB = new THREE.Group();
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * TAU + TAU / 16;
        const petal = new THREE.Group();
        petal.rotation.z = a;
        const spike = new THREE.Mesh(new THREE.ConeGeometry(R * 0.11, R * 0.54, 4), i % 2 ? crystalC : leaf);
        spike.position.set(0, R * 0.5, R * 0.16);
        spike.rotation.x = 0.62;
        petal.add(spike);
        petalsB.add(petal);
      }
      // 背后萼叶（暗绿三棱锥）
      const sepals = new THREE.Group();
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * TAU + TAU / 32;
        const s = new THREE.Mesh(new THREE.ConeGeometry(R * 0.17, R * 0.62, 3), leaf);
        s.position.set(Math.cos(a) * R * 0.8, Math.sin(a) * R * 0.8, -R * 0.14);
        s.rotation.z = a - Math.PI / 2;
        s.rotation.x = -0.2;
        sepals.add(s);
      }
      root.add(sepals, petalsA, petalsB);

      // 花蕊（一圈小八面体）
      const stamen = new THREE.Group();
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * TAU + 0.3;
        const s = new THREE.Mesh(new THREE.OctahedronGeometry(R * 0.045, 0), gP);
        s.position.set(Math.cos(a) * R * 0.3, Math.sin(a) * R * 0.3, R * 0.28);
        stamen.add(s);
      }
      root.add(stamen);

      // 倾斜光环 + 轨道棱晶
      const prisms = new THREE.Group();
      const ringA = new THREE.Group();
      ringA.add(new THREE.Mesh(new THREE.TorusGeometry(R * 1.28, R * 0.045, 12, 96), crystalA));
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * TAU + 0.4;
        const pr = new THREE.Mesh(new THREE.OctahedronGeometry(R * 0.17, 0), [crystalA, crystalB, crystalC][i]);
        pr.position.set(Math.cos(a) * R * 1.28, Math.sin(a) * R * 1.28, 0);
        pr.scale.set(0.8, 1.4, 0.8);
        pr.rotation.z = a;
        prisms.add(pr);
        const sp = this.makeGlowSprite([c1, c2, c3][i], R * 0.52, 0.26, this.tex.orb, 1.15);
        sp.position.set(Math.cos(a) * R * 1.28, Math.sin(a) * R * 1.28, 0);
        prisms.add(sp);
      }
      ringA.add(prisms);
      const holdA = new THREE.Group();
      holdA.rotation.set(1.05, 0.2, 0.14);
      holdA.add(ringA);
      root.add(holdA);
      const ringB = new THREE.Group();
      ringB.add(new THREE.Mesh(new THREE.TorusGeometry(R * 0.74, R * 0.032, 10, 72), crystalC));
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * TAU;
        const bead = new THREE.Mesh(new THREE.SphereGeometry(R * 0.06, 14, 10), gW);
        bead.position.set(Math.cos(a) * R * 0.74, Math.sin(a) * R * 0.74, 0);
        ringB.add(bead);
      }
      const holdB = new THREE.Group();
      holdB.rotation.set(-1.0, -0.28, 0.05);
      holdB.add(ringB);
      root.add(holdB);

      ptLight = new THREE.PointLight(new THREE.Color(c1), 700, R * 6, 2);
      ptLight.position.set(0, 0, R * 0.9);
      root.add(ptLight);
      parts.petalsA = petalsA; parts.petalsB = petalsB; parts.sepals = sepals; parts.prisms = prisms;
      parts.core = core; parts.octaIn = octaIn; parts.orb = orb; parts.ringA = ringA; parts.ringB = ringB; parts.stamen = stamen;
    }

    // 精灵光晕始终最后绘制（renderOrder 8）；实体网格保持默认 renderOrder 0 / 深度测试，呈现真实前后遮挡
    group.traverse((o) => { if (o.isSprite) o.renderOrder = 8; });
    root.position.z = 0;
    root.rotation.x = -0.14;
    group.position.set(b.x, b.y, 2);
    parts.pt = ptLight;
    parts.ptBase = ptLight ? ptLight.intensity : 0;
    this.bossParts = parts;
    b.parts = parts;
    this.bossGroup.visible = true;
    this.bossGroup.add(group);
    b.group = group;
    b.root = root;
    group.visible = true;
  }

  nextBossPattern(b, initial) {
    const info = BOSS_PATTERNS[b.def.key];
    const list = info.lists[b.phase] || info.lists[1];
    b.patIdx = initial ? 0 : (b.patIdx + 1) % list.length;
    b.attack = list[b.patIdx];
    b.attackT = 0;
    b.timers = {};
    b.beamCharged = false; b.beamFired = false; b.beamBase = undefined;
  }

  updateBoss(dt, dtRaw) {
    const b = this.boss;
    if (!b) return;
    const pal = this.scene.colors;
    const beatP = this.beat.pulse || 0;
    this.beamPool.begin();
    this.activeBeams.length = 0;
    b.age += dt;

    if (b.dying) {
      b.dyingT += dtRaw;
      this.timeScale += (0.28 - this.timeScale) * Math.min(1, dtRaw * 5);
      b.explodeT -= dtRaw;
      if (b.explodeT <= 0) {
        b.explodeT = 0.15;
        const ex = b.x + rand(-b.r, b.r), ey = b.y + rand(-b.r, b.r);
        const cols = [b.def.color, b.def.color2, pal.gold, '#ffffff'];
        this.particles.burst(ex, ey, { count: 26, colors: cols, speedMin: 70, speedMax: 430, lifeMin: 0.35, lifeMax: 0.9, sizeMin: 14, sizeMax: 34, drag: 1.9 });
        this.shockwaves.spawn(ex, ey, { r0: 16, r1: rand(110, 220), life: 0.5, color: cols[(Math.random() * cols.length) | 0], opacity: 0.85 });
        this.audio.sfx(Math.random() < 0.4 ? 'big_explode' : 'explode');
        this.shake = Math.max(this.shake, 12);
      }
      const shrink = Math.max(0.15, 1 - b.dyingT / 2.1);
      b.group.position.set(b.x + rand(-8, 8), b.y + rand(-8, 8), 2);
      b.group.scale.setScalar(shrink * (1 + 0.07 * Math.sin(b.age * 40)));
      if (b.parts) this.animateBossParts(b, dt, beatP);
      if (b.dyingT >= 2.35) {
        this.flash = 0.95;
        this.bigBossFinale(b);
        this.finishStage();
      }
      this.beamPool.end();
      return;
    }

    if (b.entering) {
      b.enterT += dt;
      const k = clamp(b.enterT / b.enterDur, 0, 1);
      const e = easeOutCubic(k);
      const startY = this.H / 2 + 260;
      b.x = 0;
      b.y = lerp(startY, b.baseY, e);
      b.group.position.set(b.x, b.y, 2);
      const s = 0.25 + 0.75 * easeOutCubic(k);
      b.group.scale.setScalar(s);
      b.group.rotation.z = (1 - e) * 3.4;
      if (b.parts) this.animateBossParts(b, dt, beatP);
      if (k > 0.45 && Math.random() < dt * 26) {
        this.particles.spawn({
          x: b.x + rand(-b.r, b.r), y: b.y + rand(-b.r, b.r), vx: rand(-50, 50), vy: rand(-170, -40),
          life: rand(0.4, 0.9), size: rand(12, 28), sizeEnd: 0, c0: hdrColor(b.def.color, 1.8).toArray(), drag: 1.0,
        });
      }
      if (k >= 1) {
        b.entering = false;
        b.active = true;
        b.invuln = 0.25;
        b.pauseT = 0.2;
        b.attack = '';
        b.group.rotation.z = 0;
      }
      this.beamPool.end();
      return;
    }

    // 入场后移动
    b.invuln = Math.max(0, b.invuln - dt);
    b.flash = Math.max(0, b.flash - dt);
    const t = b.age;
    const ampMul = b.phase >= 3 ? 1.15 : 1;
    if (b.def.key === 'astral') {
      b.x = Math.sin(t * 0.52) * this.W * 0.2 * ampMul;
      b.y = b.baseY + Math.sin(t * 0.86) * 36;
    } else if (b.def.key === 'solar') {
      b.x = Math.sin(t * 0.38) * this.W * 0.16 * ampMul;
      b.y = b.baseY + Math.sin(t * 0.7) * 26;
    } else if (b.def.key === 'neon') {
      b.x = Math.sin(t * 0.62) * this.W * 0.22 * ampMul;
      b.y = b.baseY + Math.sin(t * 1.1) * 28;
    } else {
      b.x = (Math.sin(t * 0.47) * this.W * 0.18 + Math.sin(t * 1.1) * 26) * ampMul;
      b.y = b.baseY + Math.cos(t * 0.63) * 28;
    }
    b.x = clamp(b.x, -this.W / 2 + b.r + 40, this.W / 2 - b.r - 40);
    b.group.position.set(b.x, b.y, 2);
    b.group.scale.setScalar(1 + 0.018 * beatP + 0.012 * Math.sin(t * 3.1));
    if (b.parts) this.animateBossParts(b, dt, beatP);

    if (b.pauseT > 0) {
      b.pauseT -= dt;
    } else {
      if (!b.attack) this.nextBossPattern(b, true);
      b.attackT += dt;
      runBossPattern(this, b, b.attack, dt);
      const info = BOSS_PATTERNS[b.def.key];
      const dur = info.durations[b.attack] || 5;
      if (b.attackT >= dur) this.nextBossPattern(b, false);
    }
    this.beamPool.end();
  }

animateBossParts(b, dt, beatP) {
    const p = b.parts, t = b.age, key = b.def.key;
    if (!p) return;
    // 整尊实体模型轻微前倾 + 缓慢摆动：在正交俯视镜头里也能读出立体体积与前后遮挡
    if (b.root) {
      b.root.rotation.x = -0.14 + Math.sin(t * 0.7) * 0.05;
      b.root.rotation.y = Math.sin(t * 0.53) * 0.1;
      b.root.rotation.z = Math.sin(t * 0.41) * 0.03;
    }
    // 自发光实体材质随节拍呼吸；内部点光同步脉动（照亮金属机身）
    for (const m of p.glowPulse || []) m.emissiveIntensity = 0.84 + 0.26 * beatP + 0.08 * Math.sin(t * 6.2);
    if (p.pt) p.pt.intensity = p.ptBase * (0.82 + 0.32 * beatP + 0.06 * Math.sin(t * 5));
    if (key === 'astral') {
      // 星环守望者：三重陀螺星环反旋、虹膜与瞳孔追随玩家、眼球缩放呼吸
      if (p.ringA) p.ringA.rotation.z = t * (0.55 + 0.12 * b.phase);
      if (p.ringB) p.ringB.rotation.z = -t * (0.85 + 0.15 * b.phase);
      if (p.ringC) p.ringC.rotation.z = t * 1.9;
      if (p.eye) {
        const pl = this.player;
        let lx = 0, ly = 0;
        if (pl) {
          lx = clamp((pl.x - b.x) / (b.r * 4), -1, 1);
          ly = clamp((pl.y - b.y) / (b.r * 4), -1, 1);
        }
        if (p.gaze) p.gaze.position.set(lx * b.r * 0.085, ly * b.r * 0.085 + Math.sin(t * 0.8) * b.r * 0.012, 0);
        p.eye.rotation.z = Math.sin(t * 0.55) * 0.05;
        p.eye.scale.setScalar(1 + 0.03 * Math.sin(t * 3.2) + 0.045 * beatP);
      }
    } else if (key === 'solar') {
      // 日冕巨像：日冕尖刺环绕旋、巨像呼吸起伏、熔金之心搏动、双拳微微上下
      if (p.shards) p.shards.rotation.z = t * (0.5 + 0.1 * b.phase);
      if (p.flares) {
        p.flares.rotation.z = -t * 0.75;
        p.flares.scale.setScalar(1 + 0.08 * Math.sin(t * 5) + 0.1 * beatP);
      }
      if (p.core) p.core.scale.setScalar(1 + 0.07 * Math.sin(t * 4.2) + 0.09 * beatP);
      if (p.orb) p.orb.rotation.y = t * 1.2;
      if (p.arcsA) p.arcsA.rotation.z = t * 0.7;
      if (p.ringA) p.ringA.rotation.z = -t * 0.55;
      if (p.colossus) p.colossus.scale.y = 1 + 0.025 * Math.sin(t * 2.4) + 0.02 * beatP;
      if (p.head) p.head.position.y = b.r * 0.56 + Math.sin(t * 2.2) * b.r * 0.02;
      if (p.fists) p.fists.position.y = Math.sin(t * 2.0) * b.r * 0.03;
    } else if (key === 'neon') {
      // 霓虹九头蛇：六条蛇颈独立摆动 + 蛇首环整体缓转 + 光栅反向旋转
      if (p.ringA) p.ringA.rotation.z = t * 0.8;
      if (p.ringB) p.ringB.rotation.z = -t * 1.25;
      if (p.core) p.core.scale.setScalar(1 + 0.04 * Math.sin(t * 6) + 0.05 * beatP);
      if (p.coreOrb) p.coreOrb.rotation.z = t * 1.6;
      if (p.heads) p.heads.rotation.z = t * 0.35;
      const necks = p.necks || [];
      for (let i = 0; i < necks.length; i++) {
        necks[i].rotation.z = (i / necks.length) * TAU + Math.PI / 6 + Math.sin(t * 1.7 + i * 1.3) * 0.14 + 0.06 * Math.sin(t * 3.9 + i);
      }
    } else {
      // 棱镜圣母：两层棱瓣反向旋开、核心棱晶翻转、花蕊与光环旋转
      if (p.petalsA) p.petalsA.rotation.z = t * (0.42 + 0.08 * b.phase);
      if (p.petalsB) p.petalsB.rotation.z = -t * (0.6 + 0.09 * b.phase);
      if (p.prisms) p.prisms.rotation.z = t * 1.15;
      if (p.core) p.core.scale.setScalar(1 + 0.05 * Math.sin(t * 4.4) + 0.07 * beatP);
      if (p.octaIn) { p.octaIn.rotation.y = t * 0.9; p.octaIn.rotation.z = t * 0.6; }
      if (p.ringA) p.ringA.rotation.z = t * 0.33;
      if (p.ringB) p.ringB.rotation.z = -t * 0.9;
      if (p.stamen) p.stamen.rotation.z = -t * 0.8;
      if (p.sepals) p.sepals.scale.setScalar(1 + 0.03 * Math.sin(t * 3.3) + 0.03 * beatP);
    }
  }

  animateBossPartsNameOnly() {}

  damageBoss(dmg, hx, hy) {
    const b = this.boss;
    if (!b || !b.active || b.dying || b.invuln > 0 || b.entering) return;
    b.hp -= dmg;
    b.flash = 0.08;
    this.addOverdrive(dmg * 0.0006);
    const w = WEAPONS[this.player.weapon];
    if (Math.random() < 0.7) {
      this.particles.burst(hx ?? b.x, hy ?? b.y, { count: 3, colors: [w.color, '#ffffff', b.def.color], speedMin: 60, speedMax: 300, lifeMin: 0.15, lifeMax: 0.38, sizeMin: 9, sizeMax: 18, drag: 2.5 });
    }
    this.audio.sfx('hit');
    if (b.hp <= 0) {
      b.hp = 0;
      this.startBossDying();
      return;
    }
    const ratio = b.hp / b.maxHp;
    if (b.phase === 1 && ratio <= 0.66) this.bossEnterPhase(2);
    else if (b.phase === 2 && ratio <= 0.33) this.bossEnterPhase(3);
  }

  bossEnterPhase(phase) {
    const b = this.boss;
    if (!b || b.dying) return;
    b.phase = phase;
    b.invuln = 1.5;
    b.pauseT = 1.25;
    b.attack = '';
    b.attackT = 0;
    b.timers = {};
    b.beamCharged = false; b.beamFired = false; b.beamBase = undefined;
    b.patIdx = 0;
    this.beamPool.begin(); this.beamPool.end();
    // 清除首领周围弹幕，给玩家喘息空间
    for (let i = this.enemyBullets.length - 1; i >= 0; i--) {
      const eb = this.enemyBullets[i];
      if (dist2(eb.x, eb.y, b.x, b.y) < 420 * 420) {
        if (Math.random() < 0.12) this.particles.burst(eb.x, eb.y, { count: 2, colors: [b.def.color, b.def.color2], speedMin: 20, speedMax: 120, lifeMin: 0.2, lifeMax: 0.45, sizeMin: 8, sizeMax: 16 });
        this.enemyBullets[i] = this.enemyBullets[this.enemyBullets.length - 1];
        this.enemyBullets.pop();
      }
    }
    const pal = this.scene.colors;
    const cols = [b.def.color, b.def.color2, pal.gold, '#ffffff'];
    this.shockwaves.spawn(b.x, b.y, { r0: 40, r1: 460, life: 0.75, color: b.def.color, opacity: 0.9 });
    this.shockwaves.spawn(b.x, b.y, { r0: 20, r1: 300, life: 0.6, color: b.def.color2, opacity: 0.85, delay: 0.08 });
    this.particles.burst(b.x, b.y, { count: 65, colors: cols, speedMin: 90, speedMax: 620, lifeMin: 0.4, lifeMax: 1.1, sizeMin: 12, sizeMax: 32, drag: 1.9 });
    this.audio.sfx('boss_phase');
    this.input.rumble(0.85, 0.8, 420);
    this.shake = Math.max(this.shake, 20);
    this.flash = Math.max(this.flash, 0.4);
    this.comboT = 3.6;
    this.score += Math.round(3000 * this.diff.score);
    this.runStats.score = this.score;
    // 阶段礼物：回复 + 超载能量
    this.spawnPickup(clamp(b.x, -this.W / 2 + 120, this.W / 2 - 120), b.y + 110, 'heal');
    this.player.overdrive = Math.min(1, this.player.overdrive + 0.25);
  }

  startBossDying() {
    const b = this.boss;
    if (!b || b.dying) return;
    b.dying = true;
    b.dyingT = 0;
    b.explodeT = 0;
    b.invuln = 999;
    b.attack = '';
    this.beamPool.begin(); this.beamPool.end();
    this.activeBeams.length = 0;
    this.timeScale = 0.28;
    this.audio.pause();
    this.audio.sfx('big_explode');
    this.input.rumble(1, 1, 700);
    this.shake = 30; this.flash = 0.55;
    // 全屏弹幕转化为烟花光屑
    for (const eb of this.enemyBullets) {
      if (Math.random() < 0.2) {
        this.particles.burst(eb.x, eb.y, { count: 2, colors: [b.def.color, b.def.color2, this.scene.colors.gold], speedMin: 30, speedMax: 160, lifeMin: 0.25, lifeMax: 0.7, sizeMin: 8, sizeMax: 20 });
      }
    }
    this.enemyBullets.length = 0;
    for (let i = this.zones.length - 1; i >= 0; i--) this.removeMesh(this.zones[i].group);
    this.zones.length = 0;
    this.score += Math.round(5000 * this.diff.score);
    this.runStats.score = this.score;
    this.combo += 10;
    this.runStats.maxCombo = Math.max(this.runStats.maxCombo, this.combo);
    this.comboT = 5;
    for (let i = 0; i < 3; i++) this.shockwaves.spawn(b.x, b.y, { r0: 30, r1: 320 + i * 130, life: 0.7 + i * 0.15, color: [b.def.color, b.def.color2, '#ffffff'][i], opacity: 0.9, delay: i * 0.07 });
    this.particles.burst(b.x, b.y, { count: 80, colors: [b.def.color, b.def.color2, this.scene.colors.gold, '#ffffff'], speedMin: 90, speedMax: 700, lifeMin: 0.4, lifeMax: 1.2, sizeMin: 14, sizeMax: 36, drag: 1.8 });
  }

  bigBossFinale(b) {
    const pal = this.scene.colors;
    const cols = [b.def.color, b.def.color2, pal.gold, '#ffffff'];
    this.particles.burst(b.x, b.y, { count: 150, colors: cols, speedMin: 100, speedMax: 900, lifeMin: 0.5, lifeMax: 1.5, sizeMin: 14, sizeMax: 42, drag: 1.6 });
    for (let i = 0; i < 4; i++) this.shockwaves.spawn(b.x, b.y, { r0: 30, r1: 300 + i * 150, life: 0.7 + i * 0.14, color: cols[i % cols.length], opacity: 0.95, delay: i * 0.05 });
    this.audio.sfx('big_explode');
    this.input.rumble(1, 1, 500);
  }

  finishStage() {
    if (this.state !== 'playing') return;
    this.collectAllPickups();
    this.stagesCleared++;
    this.runStats.stages = this.stagesCleared;
    this.disposeBoss();
    this.timeScale = 1;
    this.state = 'transition';
    this.transition = {
      t: 0, dur: 2.5, kind: 'clear',
      last: this.mode !== 'tour' || this.stagesCleared >= this.totalStages,
      clearedName: this.scene.name, nextIndex: (this.sceneIndex + 1) % SCENES.length,
    };
    this.flash = 1.0;
    if (this.transition.last) {
      this.audio.pause();
    }
  }

  updateTransition(dtRaw) {
    const tr = this.transition;
    if (!tr) { return; }
    tr.t += dtRaw;
    this.flash = Math.max(0, this.flash - dtRaw * 1.5);
    if (tr.t >= tr.dur) {
      if (tr.kind === 'clear') {
        if (tr.last) {
          this.triggerVictory();
        } else {
          this.sceneIndex = tr.nextIndex;
          this.loadScene(this.sceneIndex);
          this.state = 'playing';
          this.beginStage(false);
        }
      }
    }
  }

  triggerVictory() {
    this.state = 'victory';
    this.audio.pause();
    this.runStats.time = this.runClock;
    this.input.capture = false;
    this.callbacks.onVictory?.(this.buildStats());
  }

  // ══════════════════════ HUD 数据 ══════════════════════
  debugSkipToBoss() {
    if (this.state === 'playing' && !this.boss) this.stageT = this.bossStartT - 0.01;
  }

  getHud() {
    const p = this.player;
    const b = this.boss;
    const stageLen = Math.max(0.01, this.bossStartT + 26);
    let stageProgress = 0;
    if (b) stageProgress = b.dying ? 1 : 0.42 + 0.58 * (1 - b.hp / b.maxHp) * 0.5;
    else stageProgress = clamp(this.stageT / Math.max(0.01, this.bossStartT), 0, 1) * 0.42;
    const w = WEAPONS[p?.weapon ?? 0];
    return {
      state: this.state, paused: this.state === 'paused', mode: this.mode,
      sceneIndex: this.sceneIndex, scene: this.scene,
      stageIntroT: this.stageIntroT, stageT: this.stageT, stageProgress,
      bossWarned: this.bossWarned && !b ? true : false, bossIn: Math.max(0, this.bossStartT - this.stageT),
      boss: b ? (() => {
        b.hpDelayed += (b.hp - b.hpDelayed) * 0.05;
        return {
          active: b.active, entering: b.entering, dying: b.dying, name: b.def.name, en: b.def.en, title: b.def.title,
          hp: b.hp, maxHp: b.maxHp, hpDelayed: b.hpDelayed,
          phase: b.phase, color: b.def.color, color2: b.def.color2,
        };
      })() : null,
      score: this.score, combo: this.combo, comboT: this.comboT, mult: this.player ? this.multi : 1,
      hp: p ? p.hp : 0, maxHp: p ? p.maxHp : 100,
      overdrive: p ? p.overdrive : 0, odActive: p ? p.odActive : 0, odDur: p ? p.odDur : 6.2, odFlashT: this.odFlashT,
      dashCd: p ? p.dash.cd : 0, dashMax: p ? p.dash.max : 1.05,
      weapon: p ? p.weapon : 0, weaponDef: w,
      songTitle: this.runConfig?.song?.title || '', songArtist: this.runConfig?.song?.artist || '',
      bpm: this.audio.bpm || 120, beat: this.beat, energy: this.energySmooth,
      time: this.runClock, stagesCleared: this.stagesCleared || 0, totalStages: this.totalStages || 4,
      transition: this.transition, activeBullets: this.enemyBullets.length, enemies: this.enemies.length,
    };
  }
}