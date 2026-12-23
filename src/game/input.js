// 键鼠 + 手柄输入统一层
// 键鼠：WASD/方向键 移动 · 鼠标 瞄准 · 左键 射击 · 空格/Shift 冲刺 · Q/E/1-3/滚轮 切换武器 · F/右键 超载
// 手柄：左摇杆 移动 · 右摇杆 瞄准(无输入时自动瞄准) · RT/A 射击 · LT/B 冲刺 · LB/RB 切换武器 · Y/X 超载 · START 暂停

const PREVENT_KEYS = new Set([
  'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab',
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'KeyF', 'KeyP',
  'Digit1', 'Digit2', 'Digit3', 'ShiftLeft', 'ShiftRight',
]);

function cleanGamepadName(id) {
  if (!id) return '手柄';
  const s = id.replace(/\s*\(.*?\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
  if (/xbox/i.test(s)) return s.replace(/Xbox\s*/i, 'Xbox ');
  if (/dualsense/i.test(s)) return 'DualSense';
  if (/dualshock|wireless controller/i.test(s)) return 'DualShock';
  if (/switch|pro controller/i.test(s)) return 'Switch Pro';
  return s.slice(0, 26) || '手柄';
}

export class Input {
  constructor() {
    this.canvas = null;
    this.keys = new Set();
    this.just = new Set();
    this.capture = false;
    this.mouse = {
      x: window.innerWidth / 2, y: window.innerHeight / 2,
      nx: 0, ny: 0, moved: 0,
      left: false, right: false, leftJust: false, rightJust: false,
      wheel: 0, wheelTotal: 0,
    };
    this.gamepad = {
      connected: false, id: '', name: '', index: -1, mapping: '',
      buttons: new Array(16).fill(false), values: new Array(16).fill(0),
      prev: new Array(16).fill(false), just: new Array(16).fill(false),
      lx: 0, ly: 0, rx: 0, ry: 0, lmag: 0, rmag: 0,
      fire: 0, dash: 0, any: false,
    };
    this._lastRumble = 0;
    this._gpSource = null;
    this._install();
  }

  attachCanvas(canvas) {
    this.canvas = canvas;
  }

  _install() {
    window.addEventListener('keydown', (e) => {
      const tag = (e.target && e.target.tagName) || '';
      const typing = tag === 'INPUT' || tag === 'TEXTAREA' || (e.target && e.target.isContentEditable);
      if (typing) return;
      if (this.capture && PREVENT_KEYS.has(e.code)) e.preventDefault();
      if (!e.repeat) this.just.add(e.code);
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });
    window.addEventListener('blur', () => {
      this.keys.clear();
      this.mouse.left = false;
      this.mouse.right = false;
    });
    window.addEventListener('mousemove', (e) => {
      const m = this.mouse;
      m.x = e.clientX; m.y = e.clientY;
      m.nx = (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
      m.ny = -((e.clientY / Math.max(1, window.innerHeight)) * 2 - 1);
      m.moved = 0.35;
    });
    window.addEventListener('mousedown', (e) => {
      if (e.target && e.target.closest && e.target.closest('button, a, input, select, textarea, [data-ui]')) {
        // 仍允许点击 UI，但不把它算作射击
        if (e.target.closest('[data-game-surface]')) {
          // fallthrough
        } else if (!this.capture) return;
      }
      if (e.button === 0) { if (!this.mouse.left) this.mouse.leftJust = true; this.mouse.left = true; }
      if (e.button === 2) { if (!this.mouse.right) this.mouse.rightJust = true; this.mouse.right = true; }
    });
    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.mouse.left = false;
      if (e.button === 2) this.mouse.right = false;
    });
    window.addEventListener('contextmenu', (e) => {
      if (this.capture) e.preventDefault();
    });
    window.addEventListener('wheel', (e) => {
      const step = Math.sign(e.deltaY);
      if (step) {
        this.mouse.wheel += step;
        this.mouse.wheelTotal += step;
      }
    }, { passive: true });
    window.addEventListener('gamepadconnected', (e) => {
      this.gamepad.connected = true;
      this.gamepad.id = e.gamepad.id;
      this.gamepad.name = cleanGamepadName(e.gamepad.id);
      window.dispatchEvent(new CustomEvent('prism-gamepad', { detail: { connected: true, name: this.gamepad.name } }));
    });
    window.addEventListener('gamepaddisconnected', () => {
      this.gamepad.connected = false;
      this.gamepad.id = '';
      this.gamepad.name = '';
      window.dispatchEvent(new CustomEvent('prism-gamepad', { detail: { connected: false, name: '' } }));
    });
  }

  down(...codes) {
    for (const c of codes) if (this.keys.has(c)) return true;
    return false;
  }

  hit(...codes) {
    for (const c of codes) if (this.just.has(c)) return true;
    return false;
  }

  /** 每帧调用：轮询手柄状态与边沿触发 */
  poll() {
    const gp = this.gamepad;
    let pad = null;
    try {
      const pads = navigator.getGamepads ? navigator.getGamepads() : [];
      for (const p of pads) {
        if (p && p.connected) { pad = p; break; }
      }
    } catch { pad = null; }
    if (!pad) {
      if (gp.connected) {
        gp.connected = false; gp.id = ''; gp.name = '';
        window.dispatchEvent(new CustomEvent('prism-gamepad', { detail: { connected: false, name: '' } }));
      }
      gp.prev.fill(false);
      gp.buttons.fill(false);
      gp.values.fill(0);
      gp.just.fill(false);
      gp.lx = gp.ly = gp.rx = gp.ry = gp.lmag = gp.rmag = 0;
      gp.fire = gp.dash = 0; gp.any = false;
      return;
    }
    const wasConnected = gp.connected;
    gp.connected = true; gp.index = pad.index; gp.id = pad.id; gp.mapping = pad.mapping || 'standard';
    gp.name = cleanGamepadName(pad.id);
    if (!wasConnected) {
      window.dispatchEvent(new CustomEvent('prism-gamepad', { detail: { connected: true, name: gp.name } }));
    }
    const justWas = gp.just;
    justWas.fill(false);
    let any = false;
    for (let i = 0; i < 16; i++) {
      const b = pad.buttons[i];
      const val = b ? (typeof b === 'object' ? (b.value ?? (b.pressed ? 1 : 0)) : (b ? 1 : 0)) : 0;
      const pressed = b ? (typeof b === 'object' ? ((b.pressed ?? false) || val > 0.5) : val > 0.5) : false;
      gp.values[i] = val;
      gp.buttons[i] = pressed;
      gp.just[i] = pressed && !gp.prev[i];
      if (pressed) any = true;
      gp.prev[i] = pressed;
    }
    const dz = 0.17;
    const ax = pad.axes || [];
    let lx = ax[0] || 0, ly = ax[1] || 0, rx = ax[2] || 0, ry = ax[3] || 0;
    const dead = (v) => (Math.abs(v) < dz ? 0 : (v - Math.sign(v) * dz) / (1 - dz));
    lx = dead(lx); ly = dead(ly); rx = dead(rx); ry = dead(ry);
    let lm = Math.hypot(lx, ly);
    if (lm > 1) { lx /= lm; ly /= lm; lm = 1; }
    let rm = Math.hypot(rx, ry);
    if (rm > 1) { rx /= rm; ry /= rm; rm = 1; }
    gp.lx = lx; gp.ly = ly; gp.lmag = lm;
    gp.rx = rx; gp.ry = ry; gp.rmag = rm;
    gp.fire = Math.max(gp.values[7] || 0, gp.buttons[0] ? 1 : 0);
    gp.dash = Math.max(gp.values[6] || 0, gp.buttons[1] ? 1 : 0);
    // 十字键也并入方向，用于菜单导航与移动辅助
    gp.dpadUp = gp.buttons[12]; gp.dpadDown = gp.buttons[13]; gp.dpadLeft = gp.buttons[14]; gp.dpadRight = gp.buttons[15];
    gp.any = any || lm > 0.25 || rm > 0.25 || (gp.values[6] || 0) > 0.3 || (gp.values[7] || 0) > 0.3;
  }

  /** 主循环末尾清理边沿状态 */
  endFrame() {
    this.just.clear();
    this.mouse.leftJust = false;
    this.mouse.rightJust = false;
    this.mouse.wheel = 0;
    if (this.mouse.moved > 0) this.mouse.moved = Math.max(0, this.mouse.moved - 0.016);
  }

  rumble(strong = 0.4, weak = 0.4, ms = 90) {
    if (this.rumbleEnabled === false) return;
    if (!this.gamepad.connected) return;
    const now = performance.now();
    if (now - this._lastRumble < 55) return;
    this._lastRumble = now;
    try {
      const pads = navigator.getGamepads ? navigator.getGamepads() : [];
      const pad = pads[this.gamepad.index] || pads.find((p) => p && p.connected);
      const act = pad && (pad.vibrationActuator || (pad.hapticActuators && pad.hapticActuators[0]));
      if (!act) return;
      if (act.playEffect) {
        act.playEffect('dual-rumble', {
          startDelay: 0, duration: Math.max(20, ms),
          strongMagnitude: Math.min(1, strong), weakMagnitude: Math.min(1, weak),
        }).catch?.(() => {});
      } else if (act.pulse) {
        act.pulse(Math.min(1, strong), Math.max(20, ms));
      }
    } catch { /* 手柄可能不支持震动 */ }
  }

  reset() {
    this.keys.clear();
    this.just.clear();
    this.mouse.left = false;
    this.mouse.right = false;
    this.mouse.leftJust = false;
    this.mouse.rightJust = false;
    this.mouse.wheel = 0;
  }
}