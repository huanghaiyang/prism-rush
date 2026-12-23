// 场景、Boss 与武器定义 —— 棱镜狂潮的视觉与节奏基调
export const WORLD_H = 1000;

export const SCENES = [
  {
    id: 'astral',
    stage: 'STAGE 01',
    name: '星环回廊',
    en: 'ASTRAL RING',
    tagline: '在星环与极光之间起舞',
    desc: '深空观测站 · 失重环形回廊',
    mode: 0,
    colors: {
      primary: '#35f4ff', secondary: '#ff46d8', accent: '#8a6bff',
      enemy: '#ff5ad9', bullet2: '#5ef7ff', gold: '#ffe27a', heal: '#7dffb2', bg: '#06081c',
    },
    css: 'radial-gradient(circle at 30% 25%, #2a50ff 0%, transparent 43%), radial-gradient(circle at 74% 68%, #ff3fd0 0%, transparent 46%), linear-gradient(140deg, #06081c, #151046 55%, #06081c)',
    boss: {
      key: 'astral', name: '星环守望者', en: 'ASTRAL SENTINEL', title: '千目星环 · 轨道裁决者',
      hp: 1250, radius: 84, color: '#49f5ff', color2: '#ff4fd8',
      desc: '环绕星轨的古老观测者，以旋转光弧与星环弹幕审判闯入者。',
    },
  },
  {
    id: 'solar',
    stage: 'STAGE 02',
    name: '熔金熔炉',
    en: 'SOLAR FORGE',
    tagline: '让每一次心跳化作日珥',
    desc: '恒星铸炉 · 永昼熔金裂谷',
    mode: 1,
    colors: {
      primary: '#ffb13d', secondary: '#ff4a2a', accent: '#ffe36b',
      enemy: '#ff8a2b', bullet2: '#ffe15a', gold: '#ffd76a', heal: '#9cff8a', bg: '#150604',
    },
    css: 'radial-gradient(circle at 50% 18%, #ffb52e 0%, transparent 38%), radial-gradient(circle at 22% 78%, #ff3b1a 0%, transparent 46%), linear-gradient(150deg, #190604, #5c1608 55%, #170405)',
    boss: {
      key: 'solar', name: '日冕巨像', en: 'SOLAR COLOSSUS', title: '熔金之心 · 恒星铸炉',
      hp: 1550, radius: 92, color: '#ffb13d', color2: '#ff3d28',
      desc: '被恒星熔铸的远古巨像，以日珥光柱与陨火雨碾碎一切。',
    },
  },
  {
    id: 'neon',
    stage: 'STAGE 03',
    name: '霓虹矩阵',
    en: 'NEON MATRIX',
    tagline: '在数据洪流里逆行',
    desc: '赛博核心 · 永夜霓虹网格',
    mode: 2,
    colors: {
      primary: '#22f3ff', secondary: '#ff2bd6', accent: '#b7ff45',
      enemy: '#ff3ed1', bullet2: '#2ff4ff', gold: '#c8ff4d', heal: '#8dffb5', bg: '#07051a',
    },
    css: 'radial-gradient(circle at 76% 22%, #ff2bd6 0%, transparent 42%), radial-gradient(circle at 24% 74%, #18e7ff 0%, transparent 44%), linear-gradient(140deg, #07051a, #1a0b4d 55%, #050416)',
    boss: {
      key: 'neon', name: '霓虹九头蛇', en: 'NEON HYDRA', title: '矩阵病毒 · 九首协议',
      hp: 1850, radius: 86, color: '#ff36d8', color2: '#2df3ff',
      desc: '盘踞在矩阵深处的九首协议，用光栅牢笼与反弹弹幕封锁战场。',
    },
  },
  {
    id: 'emerald',
    stage: 'STAGE 04',
    name: '翡翠幻境',
    en: 'EMERALD DREAM',
    tagline: '于极光与花海中盛放',
    desc: '原初花园 · 翡翠水晶圣所',
    mode: 3,
    colors: {
      primary: '#3dffb9', secondary: '#d56bff', accent: '#f8ff8c',
      enemy: '#c06bff', bullet2: '#4dffc2', gold: '#f8ff8c', heal: '#a8ffd2', bg: '#031416',
    },
    css: 'radial-gradient(circle at 28% 28%, #10d995 0%, transparent 42%), radial-gradient(circle at 76% 72%, #c44bff 0%, transparent 44%), linear-gradient(140deg, #031416, #0a3840 55%, #06121f)',
    boss: {
      key: 'emerald', name: '棱镜圣母', en: 'PRISM EMPRESS', title: '万花之母 · 原初色谱',
      hp: 2250, radius: 88, color: '#42ffbd', color2: '#f7ff8a',
      desc: '万花与棱镜的原初化身，展开终焉色谱，考验你与节拍的共鸣。',
    },
  },
];

export const DIFFICULTIES = [
  { id: 'casual', name: '休闲', en: 'RELAX', desc: '弹速 -18% · 受伤 -35% · 得分 x0.8', speed: 0.82, dmg: 0.65, hp: 0.8, density: 0.82, score: 0.8 },
  { id: 'normal', name: '标准', en: 'STANDARD', desc: '原汁原味的节拍弹幕', speed: 1, dmg: 1, hp: 1, density: 1, score: 1 },
  { id: 'hard', name: '狂潮', en: 'OVERDRIVE', desc: '弹速 +16% · 弹幕更密 · 得分 x1.5', speed: 1.16, dmg: 1.4, hp: 1.16, density: 1.16, score: 1.5 },
];

export const WEAPONS = [
  {
    key: 'pulse', name: '脉冲连发', en: 'PULSE', color: '#44f3ff', icon: '✦',
    cd: 0.105, dmg: 8, speed: 1500, r: 6, count: 1, spread: 0.018, pierce: 0,
    desc: '高射速双联脉冲 · 稳定输出',
  },
  {
    key: 'spread', name: '棱镜散射', en: 'SPREAD', color: '#ffb347', icon: '✹',
    cd: 0.34, dmg: 7, speed: 1220, r: 6, count: 7, spread: 0.62, pierce: 0,
    desc: '七向扇形弹幕 · 近距离爆发',
  },
  {
    key: 'lance', name: '光锥穿透', en: 'LANCE', color: '#bcff5e', icon: '✧',
    cd: 0.25, dmg: 27, speed: 2100, r: 8, count: 1, spread: 0, pierce: 3,
    desc: '光锥贯穿 · 对 Boss 与阵列特攻',
  },
];

export const BACKGROUND_FRAGMENT = /* glsl */ `
precision highp float;
uniform float uTime;
uniform float uBeat;
uniform float uEnergy;
uniform float uMode;
uniform float uAspect;
uniform float uBoss;
uniform float uHurt;
uniform float uFlash;
uniform float uWarp;
varying vec2 vUv;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
vec2 hash22(vec2 p) {
  float n = hash21(p);
  return vec2(n, hash21(p + n * 17.13));
}
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i), b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0)), d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  mat2 m = mat2(0.8, 0.6, -0.6, 0.8);
  for (int i = 0; i < 4; i++) {
    v += a * noise(p);
    p = m * p * 2.03 + 17.3;
    a *= 0.5;
  }
  return v;
}
vec3 stars(vec2 p, float density, float t, float sz) {
  vec2 g = p * density;
  vec2 id = floor(g);
  vec2 f = fract(g) - 0.5;
  vec2 rnd = hash22(id);
  vec2 off = (rnd - 0.5) * 0.72;
  float d = length(f - off);
  float tw = 0.55 + 0.45 * sin(t * (1.0 + rnd.x * 2.5) + rnd.y * 30.0);
  float s = 1.0 - smoothstep(0.0, sz * (0.6 + 0.7 * tw), d);
  return vec3(s * tw * step(0.70, hash21(id + 7.3)));
}

vec3 sceneAstral(vec2 c, float t, float beat, float energy) {
  float r = length(c);
  float a = atan(c.y, c.x);
  float n1 = fbm(c * 2.1 + vec2(t * 0.022, -t * 0.016));
  float n2 = fbm(c * 3.1 + n1 * 1.8 + vec2(-t * 0.018, t * 0.014));
  vec3 col = mix(vec3(0.010, 0.014, 0.070), vec3(0.050, 0.024, 0.150), smoothstep(-0.5, 0.5, c.y));
  col += vec3(0.02, 0.20, 0.42) * pow(n1, 2.3) * (0.80 + 0.35 * beat);
  col += vec3(0.44, 0.05, 0.38) * pow(n2, 2.7) * (0.70 + 0.40 * beat);
  col += vec3(0.06, 0.25, 0.42) * exp(-r * 2.6) * (0.35 + 0.30 * beat) * (0.65 + 0.35 * energy);
  float ring1 = 1.0 - smoothstep(0.0, 0.0055, abs(r - 0.335 + 0.006 * sin(a * 5.0 + t * 0.15)));
  float ring2 = 1.0 - smoothstep(0.0, 0.0040, abs(r - 0.445 + 0.004 * sin(a * 7.0 - t * 0.10)));
  float arcMask = smoothstep(-0.3, 0.3, sin(a * 3.0 + t * 0.12));
  col += vec3(0.08, 0.68, 1.0) * ring1 * (0.20 + 0.55 * arcMask) * (0.65 + 0.55 * beat);
  col += vec3(1.0, 0.18, 0.72) * ring2 * (0.16 + 0.55 * (1.0 - arcMask)) * (0.55 + 0.45 * beat);
  float spokes = smoothstep(0.93, 1.0, cos(a * 12.0 + t * 0.08)) * (1.0 - smoothstep(0.295, 0.335, r)) * smoothstep(0.19, 0.29, r);
  col += vec3(0.35, 0.5, 1.0) * spokes * 0.20;
  vec2 q = c + vec2(t * 0.004, 0.0);
  col += vec3(0.55, 0.85, 1.0) * stars(q, 16.0, t, 0.050) * 0.95;
  col += vec3(1.0, 0.55, 0.9) * stars(q + vec2(5.1, 2.7), 25.0, t * 1.3, 0.062) * 0.70;
  float cy = c.y - 0.35 + c.x * 0.35; float ph = mod(t * 0.055, 1.7);
  float comet = exp(-pow((cy + (ph - 0.8) * 0.28) / 0.014, 2.0)) * exp(-pow((c.x - (ph - 0.8) * 0.7) / 0.42, 2.0));
  col += vec3(0.65, 0.88, 1.0) * comet * 0.45;
  return col;
}

vec3 sceneSolar(vec2 c, float t, float beat, float energy) {
  c.x += 0.045 * sin(c.y * 3.0 + t * 0.30);
  float w = fbm(c * 2.5 + vec2(0.0, t * 0.075));
  float w2 = fbm(c * 4.1 + w * 2.1 - vec2(t * 0.05, 0.20));
  float veins = smoothstep(0.43, 0.72, w2 + 0.20 * sin(c.y * 7.0 - t * 0.65 + c.x * 4.0));
  vec3 col = mix(vec3(0.030, 0.006, 0.010), vec3(0.150, 0.030, 0.010), smoothstep(-0.5, 0.5, c.y));
  col += vec3(0.92, 0.17, 0.02) * pow(veins, 2.0) * (0.36 + 0.22 * beat);
  col += vec3(1.0, 0.52, 0.08) * pow(veins, 4.0) * (0.40 + 0.35 * beat);
  col += vec3(0.75, 0.18, 0.04) * pow(w, 2.0) * 0.32;
  float d = length(c - vec2(0.0, 0.56));
  col += vec3(1.0, 0.40, 0.07) * exp(-d * 2.5) * (0.30 + 0.34 * beat) * (0.7 + 0.3 * energy);
  float a = atan(c.y - 0.25, c.x);
  float rays = pow(max(0.0, sin(a * 16.0 + t * 0.7 + sin(a * 5.0) * 2.0)), 7.0);
  col += vec3(1.0, 0.42, 0.10) * rays * exp(-length(c) * 2.2) * (0.14 + 0.10 * beat);
  col += vec3(0.0025, 0.0, 0.0) * 0.0;
  vec2 ep = c + vec2(0.0, -t * 0.022);
  col += vec3(1.0, 0.58, 0.18) * stars(ep, 14.0, t * 1.5, 0.050) * 0.80;
  return col;
}

vec3 sceneNeon(vec2 c, float t, float beat, float energy) {
  c.x += 0.028 * sin(c.y * 4.0 + t * 0.35);
  vec2 g = fract(c * 7.0 + vec2(t * 0.035, 0.0)) - 0.5;
  vec2 ga = abs(g);
  float lx = 1.0 - smoothstep(0.0, 0.032, ga.x);
  float ly = 1.0 - smoothstep(0.0, 0.032, ga.y);
  float glowX = 1.0 - smoothstep(0.0, 0.11, ga.x);
  float glowY = 1.0 - smoothstep(0.0, 0.11, ga.y);
  float lineGlow = max(lx, ly) * 0.36 + glowX * 0.10 + glowY * 0.10;
  vec3 col = mix(vec3(0.012, 0.010, 0.060), vec3(0.028, 0.026, 0.125), smoothstep(-0.5, 0.5, c.y));
  float side = smoothstep(-0.25, 0.5, c.x);
  col += mix(vec3(0.04, 0.50, 0.92), vec3(0.92, 0.08, 0.66), side) * lineGlow * (0.50 + 0.35 * beat);
  float bx = c.x * 0.85 + c.y * 0.55;
  float beam = pow(0.5 + 0.5 * sin(bx * 7.0 + t * 0.20), 6.0);
  col += vec3(0.48, 0.07, 0.56) * beam * 0.14 * (0.6 + 0.4 * beat);
  float bx2 = c.x * 0.5 - c.y * 0.9;
  float beam2 = pow(0.5 + 0.5 * sin(bx2 * 9.0 - t * 0.14), 7.0);
  col += vec3(0.05, 0.38, 0.52) * beam2 * 0.12 * (0.6 + 0.4 * beat);
  float cellX = floor(c.x * 7.0 + t * 0.25);
  float scan = pow(max(0.0, sin(c.y * 14.0 - t * 1.8 + cellX * 2.1)), 18.0);
  col += vec3(0.20, 0.92, 1.0) * scan * lineGlow * 0.55 * (0.5 + 0.5 * beat);
  float sweep = 1.0 - smoothstep(0.0, 0.09, abs(c.y - (fract(t * 0.07) * 1.3 - 0.65)));
  col += vec3(0.75, 0.10, 0.68) * sweep * 0.06;
  col += vec3(0.55, 0.85, 1.0) * stars(c + vec2(0.0, t * 0.008), 18.0, t, 0.048) * 0.50;
  return col;
}

vec3 sceneEmerald(vec2 c, float t, float beat, float energy) {
  float r = length(c);
  float a = atan(c.y, c.x);
  float m = fbm(c * 2.3 + vec2(t * 0.028, -t * 0.022));
  float m2 = fbm(c * 3.5 - m * 1.4 + vec2(-t * 0.02, t * 0.028));
  vec3 col = mix(vec3(0.006, 0.030, 0.040), vec3(0.012, 0.068, 0.085), smoothstep(-0.5, 0.5, c.y));
  col += vec3(0.04, 0.45, 0.32) * pow(m, 2.3) * (0.55 + 0.25 * beat);
  col += vec3(0.30, 0.08, 0.46) * pow(m2, 2.7) * (0.45 + 0.25 * beat);
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    float yBase = -0.17 + fi * 0.17;
    float wave = sin(c.x * (2.3 + fi * 0.75) + t * (0.20 + fi * 0.05) + sin(c.x * 1.6 - fi) * 1.2);
    float ribbon = exp(-pow((c.y - yBase - wave * 0.10) * 9.0, 2.0));
    vec3 rc = i == 0 ? vec3(0.08, 0.95, 0.58) : (i == 1 ? vec3(0.22, 0.72, 1.0) : vec3(0.75, 0.24, 0.95));
    col += rc * ribbon * (0.09 + 0.11 * beat + 0.07 * energy);
  }
  float rip = sin(r * 68.0 - t * 1.6 + sin(a * 6.0 + t * 0.2) * 1.2);
  float ripMask = smoothstep(0.72, 1.0, rip) * (1.0 - smoothstep(0.15, 0.56, r));
  col += vec3(0.10, 0.72, 0.52) * ripMask * (0.15 + 0.10 * beat);
  col += vec3(0.50, 1.0, 0.82) * stars(c, 15.0, t, 0.048) * 0.85;
  col += vec3(0.9, 0.85, 0.4) * stars(c + vec2(3.3, 1.9), 24.0, t * 1.4, 0.068) * 0.55;
  col += vec3(0.05, 0.32, 0.27) * exp(-r * 3.0) * (0.25 + 0.25 * beat);
  return col;
}

void main() {
  vec2 p = vec2((vUv.x - 0.5) * uAspect, vUv.y - 0.5);
  // 轻微呼吸般的整体扭曲，让画面跟随节拍“活”起来
  p += 0.007 * uBeat * vec2(sin(p.y * 11.0 + uTime * 0.8), cos(p.x * 9.0 - uTime * 0.6));
  float t = uTime;
  float beat = uBeat;
  float energy = uEnergy;
  vec3 col;
  if (uMode < 0.5) col = sceneAstral(p, t, beat, energy);
  else if (uMode < 1.5) col = sceneSolar(p, t, beat, energy);
  else if (uMode < 2.5) col = sceneNeon(p, t, beat, energy);
  else col = sceneEmerald(p, t, beat, energy);

  float r = length(p);
  // Boss 压迫感：场景染上一层节拍脉冲光
  col *= 1.0 + uBoss * 0.18 * beat;
  col += uBoss * (0.05 + 0.10 * beat) * vec3(0.85, 0.35, 0.95) * exp(-r * 2.0);
  // 暗角
  col *= 1.0 - smoothstep(0.22, 0.82, r) * 0.72;
  // 受击红闪
  col = mix(col, vec3(0.42, 0.015, 0.04) + col * 0.35, clamp(uHurt, 0.0, 1.0) * 0.62);
  // 过场闪白
  col = mix(col, vec3(1.0, 0.97, 1.0), clamp(uFlash, 0.0, 1.0) * 0.88);
  gl_FragColor = vec4(max(col, 0.0), 1.0);
}
`;

export const BACKGROUND_VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;