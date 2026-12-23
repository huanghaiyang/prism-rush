// 四位 Boss 的多阶段弹幕编排
// 每个 pattern 由 Game 每帧调用；通过 game 提供的发射/光柱/预警区接口生成弹幕。
const TAU = Math.PI * 2;

export const BOSS_PATTERNS = {
  astral: {
    durations: { spiral: 5.6, rings: 4.4, beams: 5.6, flowers: 5.5 },
    lists: {
      1: ['spiral', 'rings'],
      2: ['spiral', 'beams', 'rings', 'flowers'],
      3: ['spiral', 'beams', 'flowers', 'rings', 'spiral'],
    },
  },
  solar: {
    durations: { corona: 5.2, meteor: 5.4, beams: 5.8, supernova: 5.9 },
    lists: {
      1: ['corona', 'meteor'],
      2: ['corona', 'beams', 'meteor', 'supernova'],
      3: ['supernova', 'beams', 'meteor', 'corona', 'supernova'],
    },
  },
  neon: {
    durations: { walls: 5.5, lasers: 5.8, bounce: 5.3, crossfire: 5.9 },
    lists: {
      1: ['walls', 'bounce'],
      2: ['walls', 'lasers', 'bounce', 'walls'],
      3: ['walls', 'lasers', 'crossfire', 'bounce', 'lasers'],
    },
  },
  emerald: {
    durations: { petals: 5.5, prism: 5.9, bloom: 5.7, finale: 6.3 },
    lists: {
      1: ['petals', 'bloom'],
      2: ['petals', 'prism', 'bloom', 'petals'],
      3: ['prism', 'finale', 'bloom', 'petals', 'finale'],
    },
  },
};

function beamCycle(game, b, dt, o) {
  const cyc = b.attackT % o.period;
  const pal = game.scene.colors;
  if (cyc < o.tele) {
    if (!b.beamCharged) {
      b.beamCharged = true;
      game.audio.sfx('beam_charge');
    }
    const k = cyc / o.tele;
    const angles = o.angles(b.attackT, cyc);
    angles.forEach((a, i) => game.beam(b, a, 10 + 9 * k, 0.22 + 0.42 * k, false, i % 2 ? (o.color2 || pal.secondary) : (o.color || pal.primary)));
    if (o.onTele) o.onTele(b, dt, k);
  } else if (cyc < o.tele + o.active) {
    b.beamCharged = false;
    if (!b.beamFired) {
      b.beamFired = true;
      game.audio.sfx('dash');
      game.input.rumble(0.5, 0.5, 200);
    }
    const k = (cyc - o.tele) / o.active;
    const edge = Math.min(1, Math.min(k * 12, (1 - k) * 12));
    const angles = o.angles(b.attackT, cyc);
    angles.forEach((a, i) => game.beam(b, a, (44 + 6 * Math.sin(b.age * 30 + i)) * (0.65 + 0.35 * edge), 0.95 * edge, true, i % 2 ? (o.color2 || pal.secondary) : (o.color || pal.primary)));
    if (o.onActive) o.onActive(b, dt, k);
  } else {
    b.beamCharged = false;
    b.beamFired = false;
  }
}

function targetAngle(game, b) {
  const p = game.player;
  return Math.atan2(p.y - b.y, p.x - b.x);
}

function addZoneAtPlayer(game, b, radius, delay, extra = {}) {
  const p = game.player;
  const pal = game.scene.colors;
  game.spawnZone(
    Math.max(-game.W / 2 + 60, Math.min(game.W / 2 - 60, p.x + game.rand(-50, 50))),
    Math.max(-game.H / 2 + 60, Math.min(game.H / 2 - 60, p.y + game.rand(-40, 40))),
    radius, delay,
    { color: pal.secondary, color2: pal.gold, bullets: 12, bulletSpeed: 205, dmg: 18, ...extra },
  );
}

export function runBossPattern(game, b, name, dt) {
  const pal = game.scene.colors;
  const C = { cyan: pal.primary, mag: pal.secondary, pur: pal.accent, en: pal.enemy, b2: pal.bullet2, gold: pal.gold };
  const D = game.diff.density;
  const phase = b.phase;
  const ph = phase - 1;
  const tick = (key, interval, fn) => game.tickTimer(b, key, interval, dt, fn);
  const key = `${b.def.key}:${name}`;

  switch (key) {
    // ───────────── 星环守望者 ASTRAL SENTINEL ─────────────
    case 'astral:spiral': {
      tick('spiral', 0.118 - 0.013 * ph, () => {
        const arms = 3 + (phase >= 2 ? 1 : 0) + (phase >= 3 ? 1 : 0);
        for (let i = 0; i < arms; i++) {
          const a = b.spiral + (i * TAU) / arms + (phase >= 3 ? Math.sin(b.attackT * 2.0) * 0.35 : 0);
          game.spawnEB(b.x, b.y, a, 212 + phase * 22, {
            r: 9, color: i % 2 ? C.mag : C.cyan, shape: i % 2 ? 'diamond' : 'orb',
          });
        }
        b.spiral += 0.24 + 0.025 * phase;
      });
      tick('fan', 1.45, () => {
        game.fan(b.x, b.y, targetAngle(game, b), 3 + (phase >= 2 ? 2 : 0), 0.46, 268 + phase * 18, {
          r: 9, colors: [C.gold, C.cyan], shape: 'orb',
        });
      });
      break;
    }
    case 'astral:rings': {
      tick('rings', 0.86 - 0.08 * ph, () => {
        const n = Math.round((18 + phase * 4) * D);
        b.ringN++;
        game.ring(b.x, b.y, n, 186 + phase * 22, b.ringN * (Math.PI / n), {
          r: 9.5, colors: [C.cyan, C.b2, C.cyan, C.mag], shape: b.ringN % 2 ? 'diamond' : 'orb',
        });
        if (phase >= 2) {
          game.ring(b.x, b.y, Math.max(8, Math.round((n * 0.55) * D)), 140 + phase * 12, -b.ringN * (Math.PI / n), {
            r: 8.5, colors: [C.gold], shape: 'orb',
          });
        }
      });
      tick('fan', 1.25, () => {
        game.fan(b.x, b.y, targetAngle(game, b), 3, 0.42, 282 + phase * 16, { r: 9, colors: [C.mag], shape: 'diamond' });
      });
      break;
    }
    case 'astral:beams': {
      const n = phase >= 3 ? 4 : 2;
      beamCycle(game, b, dt, {
        period: 2.7, tele: 0.95, active: 1.15,
        angles: (t) => Array.from({ length: n }, (_, i) => b.attackT * 0 + (b.beamBase ??= targetAngle(game, b)) + t * (phase >= 3 ? 0.46 : 0.34) + (i * TAU) / n),
        color: C.cyan, color2: C.mag,
      });
      tick('mini', 0.55, () => {
        for (let i = 0; i < 2; i++) {
          game.spawnEB(b.x, b.y, b.spiral + i * Math.PI, 168 + phase * 12, {
            r: 9, color: i ? C.b2 : C.mag, shape: 'orb',
          });
        }
        b.spiral += 0.31;
      });
      tick('fan', 1.45, () => {
        game.fan(b.x, b.y, targetAngle(game, b), 3, 0.36, 270, { r: 8.5, colors: [C.gold], shape: 'diamond' });
      });
      break;
    }
    case 'astral:flowers': {
      tick('flower', 0.5 - 0.04 * ph, () => {
        const petals = 6 + phase;
        const base = b.spiral;
        for (let layer = 0; layer < 2; layer++) {
          for (let k = 0; k < petals; k++) {
            const a = base + layer * (Math.PI / petals) + (k * TAU) / petals;
            const sp = (layer === 0 ? 202 : 248) + 56 * Math.sin((k * TAU * 3) / petals + b.attackT * 1.6);
            game.spawnEB(b.x, b.y, a, sp, {
              r: 9, color: layer === 0 ? [C.mag, C.cyan, C.gold][k % 3] : C.cyan,
              shape: layer === 0 ? 'diamond' : 'orb',
            });
          }
        }
        b.spiral += 0.19;
      });
      tick('fan', 1.2, () => {
        game.fan(b.x, b.y, targetAngle(game, b), 5, 0.58, 285 + phase * 12, { r: 9, colors: [C.gold, C.mag], shape: 'orb' });
      });
      break;
    }

    // ───────────── 日冕巨像 SOLAR COLOSSUS ─────────────
    case 'solar:corona': {
      tick('ring', 0.88 - 0.07 * ph, () => {
        const n = Math.round((22 + phase * 4) * D);
        b.ringN++;
        const skip = phase >= 3 ? 4 : 5;
        game.ring(b.x, b.y, n, 176 + phase * 18, b.ringN * (Math.PI / n), {
          r: 10, colors: [C.cyan, C.gold, C.mag], shape: 'diamond', skipEvery: skip, skipPhase: b.ringN,
        });
      });
      tick('heavy', 1.75, () => {
        game.ring(b.x, b.y, Math.max(6, Math.round(10 * D)), 126, b.ringN * 0.4, {
          r: 13, colors: [C.mag], shape: 'orb',
        });
      });
      tick('fan', 1.3, () => {
        game.fan(b.x, b.y, targetAngle(game, b), 3 + (phase >= 3 ? 2 : 0), 0.4, 282 + phase * 16, { r: 9, colors: [C.gold], shape: 'orb' });
      });
      break;
    }
    case 'solar:meteor': {
      tick('zone', 0.52, () => {
        const count = phase >= 3 ? 3 : 2;
        for (let i = 0; i < count; i++) {
          const near = i === 0;
          const p = game.player;
          const x = near ? p.x + game.rand(-130, 130) : game.rand(-game.W / 2 + 90, game.W / 2 - 90);
          const y = near ? p.y + game.rand(-110, 110) : game.rand(-game.H / 2 + 90, game.H / 2 - 90);
          game.spawnZone(
            Math.max(-game.W / 2 + 60, Math.min(game.W / 2 - 60, x)),
            Math.max(-game.H / 2 + 60, Math.min(game.H / 2 - 60, y)),
            game.rand(82, 118), 1.16,
            { color: C.mag, color2: C.gold, bullets: 11, bulletSpeed: 212, dmg: 20, shape: 'diamond' },
          );
        }
      });
      tick('fan', 1.55, () => {
        game.fan(b.x, b.y, targetAngle(game, b), 3, 0.34, 290 + phase * 14, { r: 9, colors: [C.gold], shape: 'orb' });
      });
      tick('slow', 2.0, () => {
        game.ring(b.x, b.y, 8, 115, b.attackT, { r: 13, colors: [C.cyan], shape: 'orb', skipEvery: 4 });
      });
      break;
    }
    case 'solar:beams': {
      const n = phase >= 3 ? 4 : 2;
      if (b.beamBase === undefined) b.beamBase = targetAngle(game, b);
      beamCycle(game, b, dt, {
        period: 2.8, tele: 1.0, active: 1.2,
        angles: (t) => Array.from({ length: n }, (_, i) => b.beamBase + t * (phase >= 3 ? 0.42 : 0.3) + (i * TAU) / n),
        color: C.gold, color2: C.mag,
      });
      tick('ring', 1.45, () => {
        b.ringN++;
        game.ring(b.x, b.y, Math.round(14 * D), 166, b.ringN * 0.5, { r: 9.5, colors: [C.cyan, C.gold], shape: 'diamond' });
      });
      tick('fan', 1.5, () => {
        game.fan(b.x, b.y, targetAngle(game, b), 3, 0.3, 276, { r: 9, colors: [C.gold], shape: 'orb' });
      });
      break;
    }
    case 'solar:supernova': {
      tick('nova', 1.42 - 0.1 * ph, () => {
        b.ringN++;
        const n = Math.round((26 + phase * 4) * D);
        const gap = targetAngle(game, b) + (b.ringN % 2 ? 0.34 : -0.34);
        game.ring(b.x, b.y, n, 184 + phase * 16, b.attackT * 0.4, {
          r: 10, colors: [C.cyan, C.gold, C.mag], shape: 'diamond', gapAngle: gap, gapHalf: phase >= 3 ? 0.34 : 0.42,
        });
        game.ring(b.x, b.y, Math.round(11 * D), 238, b.attackT * 0.4 + 0.2, {
          r: 8.5, colors: [C.gold], shape: 'orb', gapAngle: gap, gapHalf: 0.36,
        });
      });
      tick('fire', 0.7, () => {
        const a = targetAngle(game, b);
        for (let i = -1; i <= 1; i += 2) {
          game.spawnEB(b.x, b.y, a + i * 0.24, 168, { r: 12, color: C.gold, shape: 'orb', accel: 115, bright: 2.1 });
        }
      });
      tick('fan', 1.45, () => {
        game.fan(b.x, b.y, targetAngle(game, b), 3, 0.36, 282, { r: 9, colors: [C.mag], shape: 'orb' });
      });
      if (phase >= 3) {
        tick('zone', 2.2, () => addZoneAtPlayer(game, b, 86, 1.1, { color: C.mag, color2: C.gold, bullets: 10, bulletSpeed: 200, dmg: 18 }));
      }
      break;
    }

    // ───────────── 霓虹九头蛇 NEON HYDRA ─────────────
    case 'neon:walls': {
      tick('wall', 1.24 - 0.09 * ph, () => {
        game.spawnWall(b, phase);
      });
      tick('head', 0.94, () => {
        const heads = 4;
        const h = b.headN++ % heads;
        const a = b.age * 1.35 + (h * TAU) / heads;
        const hx = b.x + Math.cos(a) * b.r * 0.98;
        const hy = b.y + Math.sin(a) * b.r * 0.98;
        const ta = Math.atan2(game.player.y - hy, game.player.x - hx);
        game.fan(hx, hy, ta, 3, 0.3, 286 + phase * 14, { r: 9, colors: [C.cyan, C.mag], shape: 'orb' });
      });
      break;
    }
    case 'neon:lasers': {
      const n = phase >= 3 ? 5 : 3;
      if (b.beamBase === undefined) b.beamBase = targetAngle(game, b);
      beamCycle(game, b, dt, {
        period: 3.0, tele: 1.0, active: 1.15,
        angles: (t) => Array.from({ length: n }, (_, i) => b.beamBase + t * 0.34 + (i * TAU) / n + Math.sin(t * 1.2) * 0.12),
        color: C.mag, color2: C.cyan,
      });
      tick('wall', 1.65, () => game.spawnWall(b, phase));
      tick('head', 1.08, () => {
        const h = b.headN++ % 4;
        const a = b.age * 1.35 + (h * TAU) / 4;
        const hx = b.x + Math.cos(a) * b.r;
        const hy = b.y + Math.sin(a) * b.r;
        const ta = Math.atan2(game.player.y - hy, game.player.x - hx);
        game.fan(hx, hy, ta, 3, 0.28, 280, { r: 9, colors: [C.cyan], shape: 'orb' });
      });
      break;
    }
    case 'neon:bounce': {
      tick('bounce', 0.7 - 0.04 * ph, () => {
        const cols = [C.mag, C.gold, C.b2];
        game.fan(b.x, b.y, targetAngle(game, b), 5 + (phase >= 3 ? 1 : 0), 0.56, 326 + phase * 10, {
          r: 8.5, colors: cols, shape: 'diamond', bounce: 2,
        });
      });
      tick('curve', 0.16, () => {
        const dir = b.ringN++ % 2 ? 1 : -1;
        for (let i = 0; i < 2; i++) {
          game.spawnEB(b.x, b.y, b.spiral + i * Math.PI, 196 + phase * 10, {
            r: 8.5, color: i ? C.cyan : C.mag, shape: 'orb', curve: (i ? 1 : -1) * dir * 0.62,
          });
        }
        b.spiral += 0.27;
      });
      tick('fan', 1.55, () => {
        game.fan(b.x, b.y, targetAngle(game, b), 3, 0.34, 276, { r: 9, colors: [C.gold], shape: 'orb' });
      });
      break;
    }
    case 'neon:crossfire': {
      tick('wall', 1.0, () => game.spawnWall(b, phase, true));
      tick('spiral', 0.135, () => {
        const arms = 3;
        for (let i = 0; i < arms; i++) {
          game.spawnEB(b.x, b.y, b.spiral + (i * TAU) / arms, 198 + phase * 12, {
            r: 8.5, color: [C.cyan, C.mag, C.gold][i], shape: i === 2 ? 'diamond' : 'orb',
          });
        }
        b.spiral += 0.26;
      });
      tick('head', 1.5, () => {
        for (let j = 0; j < 2; j++) {
          const h = b.headN++ % 4;
          const a = b.age * 1.35 + (h * TAU) / 4;
          const hx = b.x + Math.cos(a) * b.r * 0.98;
          const hy = b.y + Math.sin(a) * b.r * 0.98;
          const ta = Math.atan2(game.player.y - hy, game.player.x - hx);
          game.fan(hx, hy, ta, 3, 0.3, 282, { r: 9, colors: [C.cyan, C.mag], shape: 'orb' });
        }
      });
      break;
    }

    // ───────────── 棱镜圣母 PRISM EMPRESS ─────────────
    case 'emerald:petals': {
      tick('petals', 0.5 - 0.035 * ph, () => {
        const nA = Math.round((13 + phase * 2) * D);
        const nB = Math.round((9 + phase * 2) * D);
        const base = b.spiral;
        for (let k = 0; k < nA; k++) {
          const a = base + (k * TAU) / nA;
          const sp = 192 + phase * 14 + 48 * Math.sin((k * TAU * 3) / nA + b.attackT * 1.7);
          game.spawnEB(b.x, b.y, a, sp, { r: 9, color: k % 2 ? C.mag : C.cyan, shape: k % 2 ? 'orb' : 'diamond' });
        }
        for (let k = 0; k < nB; k++) {
          const a = -base * 1.45 + (k * TAU) / nB;
          game.spawnEB(b.x, b.y, a, 244 + phase * 12, { r: 8.5, color: C.gold, shape: 'diamond' });
        }
        b.spiral += 0.17;
      });
      tick('fan', 1.25, () => {
        game.fan(b.x, b.y, targetAngle(game, b), 3, 0.32, 286 + phase * 14, { r: 9, colors: [C.gold], shape: 'orb' });
      });
      break;
    }
    case 'emerald:prism': {
      const n = phase >= 3 ? 6 : 4;
      if (b.beamBase === undefined) b.beamBase = targetAngle(game, b);
      beamCycle(game, b, dt, {
        period: 3.2, tele: 1.0, active: 1.25,
        angles: (t) => Array.from({ length: n }, (_, i) => b.beamBase + t * 0.3 + (i * TAU) / n + Math.sin(t * 1.1 + i) * 0.25),
        color: C.cyan, color2: C.mag,
      });
      tick('curve', 0.19, () => {
        for (let i = 0; i < 2; i++) {
          game.spawnEB(b.x, b.y, b.spiral + i * Math.PI, 202 + phase * 8, {
            r: 8, color: i ? C.cyan : C.mag, shape: 'orb', curve: i ? 1.05 : -1.05,
          });
        }
        b.spiral += 0.24;
      });
      tick('fan', 1.45, () => {
        game.fan(b.x, b.y, targetAngle(game, b), 3, 0.36, 282, { r: 8.5, colors: [C.gold], shape: 'diamond' });
      });
      if (phase >= 3) {
        tick('zone', 1.9, () => addZoneAtPlayer(game, b, 82, 1.05, { color: C.mag, color2: C.gold, bullets: 10, bulletSpeed: 198, dmg: 16 }));
      }
      break;
    }
    case 'emerald:bloom': {
      tick('ring', 0.62 - 0.04 * ph, () => {
        b.ringN++;
        game.ring(b.x, b.y, Math.round((18 + phase * 3) * D), 206 + phase * 10, b.ringN * 0.22, {
          r: 8.5, colors: [C.gold, C.mag], shape: 'diamond',
        });
        game.ring(b.x, b.y, 8, 258, -b.ringN * 0.35, { r: 8, colors: [C.cyan], shape: 'orb' });
      });
      tick('spiral', 0.21, () => {
        for (let i = 0; i < 3; i++) {
          game.spawnEB(b.x, b.y, b.spiral + (i * TAU) / 3, 184 + phase * 10, {
            r: 8, color: [C.cyan, C.mag, C.gold][i], shape: 'orb', curve: (i === 1 ? -1 : 1) * 0.34,
          });
        }
        b.spiral += 0.24;
      });
      tick('fan', 1.45, () => {
        game.fan(b.x, b.y, targetAngle(game, b), 3, 0.34, 286, { r: 9, colors: [C.mag], shape: 'orb' });
      });
      break;
    }
    case 'emerald:finale': {
      if (b.beamBase === undefined) b.beamBase = targetAngle(game, b);
      beamCycle(game, b, dt, {
        period: 3.1, tele: 0.9, active: 1.15,
        angles: (t) => Array.from({ length: 4 }, (_, i) => b.beamBase + t * 0.4 + (i * TAU) / 4 + Math.sin(t * 1.3) * 0.2),
        color: C.cyan, color2: C.mag,
      });
      tick('ring', 0.76, () => {
        b.ringN++;
        game.ring(b.x, b.y, Math.round(18 * D), 200 + phase * 10, b.ringN * 0.24, {
          r: 8.5, colors: [C.cyan, C.mag, C.gold], shape: b.ringN % 2 ? 'diamond' : 'orb',
        });
      });
      tick('spiral', 0.17, () => {
        for (let i = 0; i < 3; i++) {
          game.spawnEB(b.x, b.y, b.spiral + (i * TAU) / 3, 198 + phase * 8, {
            r: 8, color: [C.cyan, C.mag, C.gold][i], shape: 'orb', curve: (i % 2 ? -1 : 1) * 0.68,
          });
        }
        b.spiral += 0.22;
      });
      tick('zone', 1.75, () => addZoneAtPlayer(game, b, 84, 1.1, { color: C.mag, color2: C.gold, bullets: 11, bulletSpeed: 200, dmg: 18 }));
      tick('fan', 1.4, () => {
        game.fan(b.x, b.y, targetAngle(game, b), 3, 0.32, 292, { r: 8.5, colors: [C.gold], shape: 'orb' });
      });
      break;
    }
  }
}