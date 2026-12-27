// gamepad.js — controllers: reading one, whether it's what the player is using, and its buttons' names and
// shapes. What each button does is in padplay.js.
//
// Standard layout: 0 bottom face button (cross / A), 1 right (circle / B), 2 left (square / X), 3 top (triangle / Y),
// 4 to 7 L1 R1 L2 R2, 8 Create, 9 Options, 10 and 11 the sticks pressed in, 12 to 15 the d-pad.

const DPAD = { 12: 'up', 13: 'down', 14: 'left', 15: 'right' };
const PUSH = 0.5, LET_GO = 0.35;        // moving a highlight: how far counts as pushed, and as let go
const REPEAT_WAIT = 350, REPEAT = 120;  // ms, with a direction held
const DEAD = 0.25, FULL = 0.95;         // a stick's reach: still below, full speed above
const DOWN = new Set([0, 1, 2, 3, 4, 5, 8, 9, 10, 11]); // buttons with a job (the triggers are read as analog)

function stickDir(x, y, was) {
  const ax = Math.abs(x), ay = Math.abs(y), len = Math.hypot(x, y);
  if (len < (was ? LET_GO : PUSH)) return null;
  const d = ax > ay ? (x > 0 ? 'right' : 'left') : (y > 0 ? 'down' : 'up');
  // near a diagonal, keep the direction already pushed: one push is one move
  if (was && d !== was && (len < PUSH || Math.max(ax, ay) < 1.7 * Math.min(ax, ay))) return was;
  return d;
}
function reach(x, y) {
  const len = Math.hypot(x, y);
  if (len < DEAD) return [0, 0];
  const k = Math.min(1, (len - DEAD) / (FULL - DEAD)) / len;
  return [x * k, y * k];
}
export function familyOf(id) {
  // Xbox first: "Xbox Wireless Controller" has PlayStation's "wireless controller" in it too
  return /045e|xbox|xinput/i.test(id) ? 'xbox'
    : /057e|pro controller|joy-con/i.test(id) ? 'nintendo'
      : /054c|dualsense|dualshock|playstation|wireless controller/i.test(id) ? 'ps' : 'xbox';
}

// The controller in use: the last one with a button down or a stick moved. Some computers list a controller twice,
// the first a copy that never changes.
let padIndex = null;
const lastAxes = {};
function activePad() {
  let pads = [];
  try { pads = [...(navigator.getGamepads?.() || [])].filter((p) => p?.connected); } catch { /* not allowed here */ }
  // a stick counts when it moves, not where it rests (one can rest off-center)
  const used = pads.find((p) => p.buttons.some((b) => b.pressed)
    || p.axes.some((a, i) => Math.abs(a - (lastAxes[p.index]?.[i] ?? a)) > 0.5));
  for (const p of pads) if (!lastAxes[p.index] || p === used) lastAxes[p.index] = [...p.axes];
  if (used) padIndex = used.index;
  return pads.find((p) => p.index === padIndex) || pads[0] || null;
}

export const pad = {
  id: '', family: 'xbox', standard: true, connected: false, seen: false,
  x: 0, y: 0, rx: 0, ry: 0, l2: 0, r2: 0,   // the sticks (dead zone taken out) and the triggers
  held: [], stick: null, nextRepeat: 0,
  waitLetGo: false,                         // a direction still held from the last screen moves nothing on this one

  /** Once a frame (ms: a clock). What's new: buttons pressed and released, a direction to move a highlight (stick or
   *  d-pad) and the d-pad's alone, whether it was used at all, and whether it has just gone. */
  poll(ms) {
    const out = { pressed: [], dir: null, dpad: null, used: false, button: false, lost: false };
    const p = activePad();
    if (!p) {
      out.lost = this.connected;
      this.connected = false; this.held = []; this.stick = null; this.x = this.y = this.rx = this.ry = this.l2 = this.r2 = 0;
      return out;
    }
    const fresh = !this.connected;
    this.connected = this.seen = true;
    if (p.id !== this.id || fresh) { this.id = p.id; this.family = familyOf(p.id); document.body.dataset.pad = this.family; }
    this.standard = p.mapping === 'standard';
    const held = Array.from(p.buttons, (b) => b.pressed);
    const a = (i) => p.axes[i] || 0;
    const stick = stickDir(a(0), a(1), fresh ? null : this.stick);
    [this.x, this.y] = reach(a(0), a(1)); [this.rx, this.ry] = reach(a(2), a(3));
    const trig = (i) => { const v = p.buttons[i]?.value ?? (held[i] ? 1 : 0); return v < 0.12 ? 0 : v; };
    this.l2 = trig(6); this.r2 = trig(7);
    const di = [12, 13, 14, 15].find((i) => held[i]);
    const down = di ? DPAD[di] : stick;
    if (!down && !this.x && !this.y) this.waitLetGo = false;
    if (fresh) {
      // the press that shows the browser a controller only says "I'm here": it presses nothing
      out.used = out.button = held.some(Boolean); this.waitLetGo = !!down;
    } else {
      let dir = null;
      held.forEach((h, i) => {
        if (!h || this.held[i]) return;
        out.used = out.button = true;
        if (DPAD[i]) dir = out.dpad = DPAD[i]; else if (DOWN.has(i)) out.pressed.push(i);
      });
      if (!dir && stick && stick !== this.stick) dir = stick;
      if (this.x || this.y || this.rx || this.ry || this.l2 || this.r2) out.used = true;
      if (dir) this.nextRepeat = ms + REPEAT_WAIT;
      else if (down && ms >= this.nextRepeat) { dir = down; if (di) out.dpad = down; this.nextRepeat = ms + REPEAT; }
      out.dir = dir;
      if (this.waitLetGo) { out.dir = out.dpad = null; }
    }
    this.held = held; this.stick = stick;
    return out;
  },
};

export function rumble(ms, strength) {
  try {
    activePad()?.vibrationActuator?.playEffect?.('dual-rumble', { duration: ms, strongMagnitude: strength, weakMagnitude: strength * 0.6 })?.catch?.(() => {});
  } catch { /* not supported */ }
}

// ------------------------------------------------------------------ what the player touched last
let on = false;
const changed = [];
export const padOn = () => on;
export function onPadChange(f) { changed.push(f); }
export function setPadOn(v) {
  if (on === v) return;
  on = v; document.body.classList.toggle('pad-on', v);
  for (const f of changed) f(v);
}
let moved = 0;
addEventListener('keydown', (e) => { if (e.isTrusted) setPadOn(false); }, true);
addEventListener('pointerdown', (e) => { if (e.isTrusted) setPadOn(false); }, true);
// a mouse picked up again (a nudge of the table isn't)
addEventListener('pointermove', (e) => {
  if (!on || !e.isTrusted) { moved = 0; return; }
  moved += Math.abs(e.movementX || 0) + Math.abs(e.movementY || 0);
  if (moved > 12) setPadOn(false);
}, true);

// ------------------------------------------------------------------ button names and shapes
// A button is <i class="pad-b" data-b="bottom">; the styles here give it the controller's own name or shape, and show
// it only while a controller is being used.
/** Words with {bottom}-style buttons in them, as HTML. */
export const btns = (s) => s.replace(/\{([a-z0-9]+)\}/g, (_, b) => `<i class="pad-b" data-b="${b}" role="img" aria-label="${SAY[b] || b}"></i>`);
/** Words for the keyboard and mouse, and the same thing said for a controller: the page shows whichever is in use. */
export const kp = (keys, padWords = '') => `${keys ? `<span class="for-keys">${keys}</span>` : ''}${padWords ? `<span class="for-pad">${btns(padWords)}</span>` : ''}`;

const SAY = { bottom: 'Cross or A', right: 'Circle or B', left: 'Square or X', top: 'Triangle or Y', ls: 'Left stick', rs: 'Right stick', dpad: 'D-pad', l1: 'L1', r1: 'R1', l2: 'L2', r2: 'R2', l3: 'L3', r3: 'R3', create: 'Create', options: 'Options' };
const ANY = { ls: 'L stick', rs: 'R stick', dpad: 'D-pad' };
const NAMES = {
  ps: { l1: 'L1', r1: 'R1', l2: 'L2', r2: 'R2', l3: 'L3', r3: 'R3', create: 'Create', options: 'Options', ...ANY },
  xbox: { bottom: 'A', right: 'B', left: 'X', top: 'Y', l1: 'LB', r1: 'RB', l2: 'LT', r2: 'RT', l3: 'LS', r3: 'RS', create: 'View', options: 'Menu', ...ANY },
  nintendo: { bottom: 'B', right: 'A', left: 'Y', top: 'X', l1: 'L', r1: 'R', l2: 'ZL', r2: 'ZR', l3: 'LS', r3: 'RS', create: '−', options: '+', ...ANY },
};
// PlayStation's symbols are drawn: fonts often lack them
const SHAPES = { bottom: '<path d="M4 4l12 12M16 4L4 16"/>', right: '<circle cx="10" cy="10" r="6.6"/>', left: '<path d="M4 4h12v12H4z"/>', top: '<path d="M10 3l7.2 12.6H2.8z"/>' };
let css = '';
for (const [f, names] of Object.entries(NAMES)) for (const [b, n] of Object.entries(names)) css += `body[data-pad=${f}] .pad-b[data-b=${b}]::before{content:'${n}'}\n`;
for (const [b, d] of Object.entries(SHAPES)) {
  const url = `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="none" stroke="#000" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round">${d}</svg>`)}")`;
  css += `body[data-pad=ps] .pad-b[data-b=${b}]::before{content:'';width:.95em;height:.95em;background:currentColor;-webkit-mask:${url} center/contain no-repeat;mask:${url} center/contain no-repeat}\n`;
}
document.head.append(Object.assign(document.createElement('style'), { textContent: css }));

/** The controls list, for How to Play and Settings (while a controller has been seen). */
export const PAD_CONTROLS = [
  ['{ls}', 'Spin the globe under the cursor'],
  ['{dpad}', 'Jump to the next station, peak or dome that way'],
  ['{bottom}', 'Pick what\'s under the cursor: place A, then place B, then a route card to build'],
  ['{right}', 'Back: cancel the tool, the route or the selection'],
  ['{left}', 'Places list (on a route card: Plan it)'],
  ['{top}', 'To the buttons: a warning, the open panel, then the tools (on a route card: its details)'],
  ['{l2} {r2}', 'Zoom out and in'],
  ['{rs}', 'Tilt; in menus, scroll'],
  ['{l1}', 'Game speed 1x / 2x / 4x'],
  ['{r1}', 'Next line: its trains, Ride and repairs'],
  ['{create}', 'Pause / resume the clock; hold it to report a bug'],
  ['{l3}', 'Undo (within 10 s): press the left stick in'],
  ['{r3}', 'X-ray: press the right stick in'],
  ['{options}', 'Pause menu'],
];
export function padControlsHtml() {
  if (!pad.seen) return '';
  return `<h3 style="margin-top:18px">Controller</h3><div class="keys pad-keys">${PAD_CONTROLS.map(([b, t]) => `<span>${btns(b)}</span><span>${t}</span>`).join('')}</div>${pad.standard ? '' : '<p>Controllers work best in Chrome or Edge.</p>'}`;
}
