// padplay.js — the whole game on a controller.
//
// On the globe a cursor stays in the middle of the view and the left stick spins the planet under it; the d-pad jumps
// it to the next station, peak or dome that way. Cross picks what's under it by the game's own tap(), so every rule of
// a mouse click holds. Everywhere else (menus, route cards, panels, the toolbar) the stick or d-pad moves a bright
// highlight between the screen's own buttons, and cross clicks it.
import * as THREE from 'three';
import { pad, padOn, setPadOn, onPadChange, rumble, btns } from './gamepad.js';
import { $, isShown } from './menus.js';
import * as audio from './audio.js';

const CROSS = 0, CIRCLE = 1, SQUARE = 2, TRIANGLE = 3, L1 = 4, R1 = 5, CREATE = 8, OPTIONS = 9, L3 = 10, R3 = 11;
const SPIN = 640;          // the stick's full speed, as a drag of this many pixels a second
const ZOOM_RATE = 1.5;     // the triggers: e-folds of height a second
const TILT_RATE = 0.9;
const MAGNET = 44;         // px: let go this near a station and the cursor settles on it
const JUMP_MAX = 75;       // degrees: nothing to jump to within this, and the d-pad steps to the next district
const LOOK_MS = 90;        // how often the cursor looks at what's under it
const POLE = 260;          // px: how far the cursor itself moves past the camera's reach, near the poles
const DEG = Math.PI / 180;
const UP = new THREE.Vector3(0, 1, 0);

const shown = (e) => !!(e && e.isConnected && e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden');
const signOf = (e) => e.id || [e.tagName, ...Object.entries(e.dataset).map((x) => x.join('=')), Object.keys(e.dataset).length ? '' : e.textContent].join('|');

export class PadPlay {
  /** h: main.js's input handlers (the controller goes through the same ones as the mouse and keyboard). */
  constructor(G, h) {
    this.G = G; this.h = h; this.t = 0;
    this.hudOn = false;             // on the HUD's buttons, not the globe
    this.cur = null; this.mem = null; this.memory = new Map();
    this.last = ''; this.openedAt = 0;
    this.offY = 0; this.under = null; this.lookAt = 0; this.still = 1; this.wiping = null;
    this.lost = false;
    this.createDown = false;        // Create went down, and hasn't opened "Report a bug"
    const el = (id, html = '') => { const d = document.createElement('div'); d.id = id; d.hidden = true; d.innerHTML = html; d.setAttribute('aria-hidden', 'true'); document.body.append(d); return d; };
    this.cursor = el('pad-cursor', '<i></i><span></span>');
    this.legend = el('pad-legend');
    onPadChange((v) => { if (v) this.lostNote(false); else this.rest(); });
    addEventListener('keydown', () => this.lostNote(false), true);
    if (matchMedia('(hover: hover) and (pointer: fine)').matches || /Windows NT/.test(navigator.userAgent)) {
      this.note = document.createElement('p'); this.note.className = 'title-pad'; this.note.textContent = 'Controller? Press any button';
      $('#title').append(this.note);
    }
  }
  get game() { return this.G.game; }
  get hud() { return this.G.game.hud; }
  rumble(ms, k) { if (padOn() && this.G.settings.vibration !== false) rumble(ms, k); }
  /** The mouse or keyboard took over: nothing of the controller's stays on the screen. */
  rest() { this.unlight(); this.hudOn = false; this.endWipe(); this.hideCursor(); this.legend.hidden = true; this.last = ''; }

  // ------------------------------------------------------------------ once a frame
  tick(dt) {
    this.t += dt * 1000;
    const r = pad.poll(this.t);
    // Create acts as it's let go: held for a second, it opens "Report a bug" instead (vendor/report.js)
    if (r.pressed.includes(CREATE)) { this.createDown = true; r.pressed = r.pressed.filter((i) => i !== CREATE); }
    if (r.lost || window.gameReport?.isOpen?.() || window.otherDevices?.isOpen?.()) this.createDown = false;
    else if (this.createDown && !pad.held[CREATE]) { this.createDown = false; r.pressed.push(CREATE); }
    if (r.lost && padOn()) {
      setPadOn(false);
      if (this.G.screen === 'play') this.G.openPause();
      this.lostNote(true);
    }
    this.titleNote();
    if (!pad.connected) return;
    if (this.lost) this.lostNote(false);
    const was = padOn();
    if (r.used) setPadOn(true);
    if (!padOn()) return;
    if (!was) { r.pressed = []; r.dir = r.dpad = null; this.createDown = false; } // taking over from the mouse only shows where it is
    if (window.otherDevices?.isOpen?.()) { if (r.button) window.otherDevices.dismiss(); pad.waitLetGo = true; return; }
    if (window.gameReport?.isOpen?.()) { if (r.pressed.includes(CIRCLE)) window.gameReport.close(); pad.waitLetGo = true; return; }
    // one way in for every input, as the mouse and keyboard have: sound, a ride left, the title's ride ended
    if (r.button && !r.pressed.length) audio.unlockAudio();
    r.pressed = r.pressed.filter((i) => !this.usedUp(i));
    if (r.dir && this.h.anyInput('pad')) { r.dir = r.dpad = null; pad.waitLetGo = true; }

    let s = this.enterScope();
    for (const i of r.pressed) {
      this.press(s, i);
      const n = this.enterScope();
      if (n.name !== s.name) { s = n; break; }
    }
    if (r.dir || r.dpad) { if (s.name === 'globe') { if (r.dpad) this.jump(r.dpad); } else if (r.dir && !pad.waitLetGo) this.move(s, r.dir); }
    if (s.name === 'globe') this.globe(dt); else { this.endWipe(); this.hideCursor(); }
    if (['globe', 'hud', 'cards'].includes(s.name)) this.look(dt);
    if (s.name === 'cards') this.lightCard();
    else if (s.name === 'hud') { if (!this.focused(s)) this.hudOn = false; }
    else if (s.root) { this.focused(s); if (pad.ry) this.scroll(s, pad.ry * dt * 900); }
    this.drawLegend(s);
  }
  /** A press that only ends something: a ride, or the crossing's film. */
  usedUp(i) {
    const g = this.game;
    if (g.cinematic && !this.G.overlays.length) {
      if ([CROSS, CIRCLE, OPTIONS].includes(i) && g.cinematic.t > 0.5) this.h.anyInput('key', 'Escape');
      return true;
    }
    return this.h.anyInput('key', i === CROSS ? 'Enter' : 'Pad');
  }
  key(code) { return this.h.key({ code, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false }); }

  // ------------------------------------------------------------------ where the player is
  scope() {
    const G = this.G, g = this.game;
    const by = (id) => ({ name: id, root: document.getElementById(id) });
    if (isShown('confirm')) return by('confirm');
    if (isShown('finale')) return by('finale');
    const top = G.overlays[G.overlays.length - 1];
    if (top) return by(top);
    if (G.screen === 'title') return by('title');
    if (G.screen !== 'play' || !g.playing || g.cinematic || g.ride || g.pauseReasons.has('result')) return { name: 'wait', root: null };
    if (this.hudOn) return { name: 'hud', root: this.hud.root }; // (over the route cards too: a warning's buttons)
    if (g.route.cards && this.hud.panel?.kind === 'cards') return { name: 'cards', root: this.hud.panel.el };
    return { name: 'globe', root: null };
  }
  enterScope() {
    const s = this.scope();
    if (s.name !== this.last) {
      pad.waitLetGo = true; this.openedAt = this.t;
      if (this.cur) this.memory.set(this.last, this.mem);
      // back from a screen opened over this one: where it was; otherwise its main button (HUD code lights its own)
      const over = ['settings', 'howto', 'credits', 'slots', 'confirm', 'merit', 'tech'].includes(this.last);
      if (s.name !== 'hud') { this.unlight(); this.mem = over ? this.memory.get(s.name) || null : null; }
      if (!['hud', 'globe'].includes(s.name)) this.hudOn = false;
      this.last = s.name;
    }
    return s;
  }

  // ------------------------------------------------------------------ the highlight
  stops(s) { return [...s.root.querySelectorAll('button, input[type=range], a[href], .ms-chip')].filter((e) => !e.disabled && !e.classList.contains('hud-marker') && shown(e)); }
  light(e) {
    if (this.cur && this.cur !== e) this.cur.classList.remove('pad-focus');
    this.cur = e; if (!e) return;
    const fresh = !e.classList.contains('pad-focus');
    e.classList.add('pad-focus'); this.mem = signOf(e); this.onWarning = !!e.closest('.disaster');
    if (fresh) { e.scrollIntoView({ block: 'nearest', inline: 'nearest' }); if (document.activeElement?.matches?.('button, input, a')) document.activeElement.blur(); }
  }
  unlight() { this.cur?.classList.remove('pad-focus'); this.cur = null; }
  focused(s) {
    if (this.cur && s.root.contains(this.cur) && !this.cur.disabled && shown(this.cur)) return this.cur;
    this.unlight();
    const all = this.stops(s);
    let e = this.mem && all.find((x) => signOf(x) === this.mem); // the same button after a redraw
    if (!e && s.name === 'hud') {
      // a button that went (a train removed, a repair paid for): the panel's next one, or back to the globe
      e = this.panelMem && this.hud.panel?.kind === this.panelMem ? this.panelStart() : null;
      if (!e && this.onWarning) e = all.find((x) => x.closest('.disaster')); // (Brace paid for: the warning's other buttons)
      if (!e) { this.mem = null; return null; }
    }
    if (!e) {
      const is = (q) => all.find((x) => x.matches(q));
      e = s.name === 'confirm' ? is('[data-act=cancel]') : s.name === 'settings' ? is('input') : null;
      e = e || is('.tnode.focus') || is('.tnode.can') || is('.tnode') || is('.btn.primary') || is('.tabs .on, .howto-tabs .on') || is('.btn:not([data-act=back])') || is('button:not([data-act=back]):not([data-act=mute])') || all[0];
    }
    if (e) this.light(e);
    this.panelMem = this.hud.rightCol.contains(e) ? this.hud.panel?.kind : null;
    return this.cur;
  }
  /** The nearest button that way: straight ahead first, then off to the side. */
  nextTo(s, from, dir) {
    const a = from.getBoundingClientRect(), hz = dir === 'left' || dir === 'right', sg = dir === 'right' || dir === 'down' ? 1 : -1;
    const lo = (r) => (hz ? r.left : r.top), hi = (r) => (hz ? r.right : r.bottom), clo = (r) => (hz ? r.top : r.left), chi = (r) => (hz ? r.bottom : r.right);
    const mid = (r) => (lo(r) + hi(r)) / 2;
    let best = null, bs = Infinity;
    for (const e of this.stops(s)) {
      if (e === from) continue;
      const r = e.getBoundingClientRect();
      if ((mid(r) - mid(a)) * sg <= 4) continue;
      const edge = sg > 0 ? lo(r) - hi(a) : lo(a) - hi(r);
      if (edge < -0.6 * Math.min(hi(a) - lo(a), hi(r) - lo(r))) continue; // beside it, not past it
      const gap = Math.max(0, clo(r) - chi(a), clo(a) - chi(r));
      const score = Math.max(0, edge) + gap * 2.2 + Math.abs((clo(r) + chi(r)) - (clo(a) + chi(a))) * 0.08 + (e.matches('.title-link') ? 900 : 0);
      if (score < bs) { bs = score; best = e; }
    }
    return best;
  }
  scroll(s, dy) {
    const box = [s.root, ...s.root.querySelectorAll('*')].find((e) => e.scrollHeight > e.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(e).overflowY));
    if (box) { box.scrollBy(0, dy); return true; }
    return false;
  }
  move(s, dir) {
    if (s.name === 'wait') return;
    if (s.name === 'cards') { this.moveCard(dir); return; }
    const had = !!this.cur; // (none yet: the push only shows it. A panel redrawn since the last frame still had one)
    const f = this.focused(s); if (!f || !had) return;
    if (f.type === 'range' && (dir === 'left' || dir === 'right')) {
      f.value = String(+f.value + (dir === 'right' ? 0.05 : -0.05)); f.dispatchEvent(new Event('input', { bubbles: true })); return;
    }
    const n = this.nextTo(s, f, dir);
    if (n) { this.light(n); this.panelMem = this.hud.rightCol.contains(n) ? this.hud.panel?.kind : null; }
    else if (dir === 'up' || dir === 'down') this.scroll(s, dir === 'up' ? -140 : 140);
  }

  // ------------------------------------------------------------------ presses
  press(s, i) {
    const since = this.t - this.openedAt;
    switch (s.name) {
      case 'wait': return;
      case 'globe': return this.pressGlobe(i);
      case 'cards': {
        const g = this.game, r = g.route;
        if (i === CROSS) { if (since > 350 && r.hi >= 0) g.buildCard(r.hi); }
        else if (i === CIRCLE) g.cancel();
        else if (i === SQUARE) { if (since > 350 && r.hi >= 0 && !this.hud.panel.el.querySelector('.rcard.hi .rc-planned')) g.planCard(r.hi); }
        else if (i === TRIANGLE) { if (this.warned()) this.toButtons(); else this.hud.toggleDetails(); }
        else if (i !== R1) this.anywhere(i);
        return;
      }
      case 'hud': {
        if (i === CROSS) { const e = this.focused(s); if (e) this.clickHud(e); }
        else if (i === CIRCLE) this.leaveHud();
        else if (i === TRIANGLE) this.toButtons(true);
        else this.anywhere(i);
        return;
      }
      default:
        if (i === CROSS) {
          if (since < (s.name === 'result' || s.name === 'finale' ? 900 : 200)) return; // (a screen that opens by itself)
          const e = this.focused(s); if (e && e.type !== 'range') e.click();
        } else if (i === CIRCLE) { if (s.name !== 'title') this.key('Escape'); }
        else if (i === OPTIONS) { if (s.name === 'pause') this.key('KeyP'); }
        else if (i === L1 || i === R1) {
          if (s.name === 'howto') { s.root.querySelector(i === L1 ? '[data-act=prev]' : '[data-act=next]')?.click(); this.unlight(); this.light(s.root.querySelector('.howto-tabs .on')); }
          else if (s.name === 'merit') { const tabs = [...s.root.querySelectorAll('[data-tab]')]; const to = tabs[tabs.findIndex((x) => x.classList.contains('on')) + (i === L1 ? -1 : 1)]; if (to) { this.mem = signOf(to); this.unlight(); to.click(); } }
        }
    }
  }
  /** Buttons that do the same on the globe, the HUD and the route cards. */
  anywhere(i) {
    if (i === L1) this.key('KeyF');
    else if (i === R1) this.nextLine();
    else if (i === SQUARE) { this.key('Slash'); this.toPanel(); }
    else if (i === CREATE) this.key('Space');
    else if (i === OPTIONS) this.key('KeyP');
    else if (i === L3) this.key('KeyU');
    else if (i === R3) this.key('KeyV');
  }
  pressGlobe(i) {
    const g = this.game;
    if (i === CROSS) {
      const p = this.point();
      if (g.tool === 'demolish') this.wiping = { ...p, going: false }; // held and moved: a drag across districts
      else this.h.tap(p.x, p.y, 0);
      this.lookAt = 0;
    } else if (i === CIRCLE) g.cancel();
    else if (i === TRIANGLE) this.toButtons();
    else this.anywhere(i);
  }
  /** Every line in turn, with its panel's buttons at hand. */
  nextLine() {
    const g = this.game, lines = g.sim.lines();
    if (!lines.length) { audio.sfx('ui-error'); return; }
    if (g.tool !== 'route') g.setTool('route'); else if (g.route.a != null) g.clearRoute();
    const at = g.selection?.kind === 'line' ? lines.findIndex((l) => l.id === g.selection.id) : -1;
    const sel = { kind: 'line', id: lines[(at + 1) % lines.length].id };
    audio.sfx('ui-click'); g.select(sel); g.flyToSelection(sel);
    this.toPanel();
  }

  // ------------------------------------------------------------------ the HUD's buttons
  warned() { return shown(this.hud.root.querySelector('.disaster')); }
  panelStart() {
    const p = this.hud.panel; if (!p) return null;
    const ok = (q) => [...p.el.querySelectorAll(q)].find((e) => !e.disabled && shown(e));
    return ok('[data-a=repair]') || ok('[data-a=add]') || ok('.pick.on') || ok('.pick') || ok('.place') || ok('.row [data-a]') || ok('[data-a]') || ok('button');
  }
  toPanel() {
    const e = this.panelStart(); if (!e) return;
    this.hudOn = true; this.unlight(); this.light(e); this.panelMem = this.hud.panel.kind;
  }
  /** Triangle: the most pressing buttons first (a warning, a plan that can be built, the open panel), then the tools. */
  toButtons(next = false) {
    const root = this.hud.root;
    const groups = ['.disaster', '.plan-chip.ready', '.rpanel', '.toolbar', '.topbar']
      .map((q) => root.querySelector(q)).filter((b) => shown(b) && !(b.matches('.rpanel') && this.hud.panel?.kind === 'cards') && b.querySelector('button:not(:disabled):not([data-close])'));
    if (!groups.length) return;
    const at = next ? groups.findIndex((b) => b.contains(this.cur)) : -1;
    const b = groups[(at + 1) % groups.length];
    const e = b.matches('.rpanel') ? this.panelStart() : b.querySelector('.tool.hint') || b.querySelector('.pc-build') || [...b.querySelectorAll('button')].find((x) => !x.disabled && shown(x));
    this.hudOn = true; this.unlight(); this.light(e); this.panelMem = b.matches('.rpanel') ? this.hud.panel.kind : null;
    audio.sfx('ui-click');
  }
  leaveHud() {
    const inPanel = this.hud.rightCol.contains(this.cur), k = this.hud.panel?.kind;
    this.hudOn = false;
    if (inPanel && k === 'line') this.game.select(null);
    else if (inPanel && ['places', 'breakdown', 'layers'].includes(k)) this.hud.closeTopPanel();
    audio.sfx('ui-cancel');
  }
  clickHud(e) {
    const g = this.game, hud = this.hud, before = hud.panel?.kind, inPanel = hud.rightCol.contains(e);
    const { tool, act, d, a, k } = e.dataset, skip = e.hasAttribute('data-skip');
    if (e.matches('.ms-chip')) { this.key('KeyK'); return; }
    e.click();
    const now = hud.panel?.kind;
    if (this.scope().name !== 'hud' || (now === 'cards' && before !== 'cards')) { this.hudOn = false; return; }
    if (tool === 'places' || tool === 'more' || tool === 'green') this.toPanel();
    else if (now && now !== before && !['cell', 'station', 'cards'].includes(now)) this.toPanel();
    else if (now && now !== before && now === 'station' && inPanel) this.toPanel();
    else if (tool || skip || a === 'routeFrom' || d === 'show' || (act && act !== 'pause' && act !== 'speed') || (inPanel && !now)) this.hudOn = false;
    // a kind of greenery or station is chosen: on to the globe to place it (an attraction has a look to choose first)
    else if (inPanel && ['green', 'stationTool'].includes(now) && k !== 'attraction') this.hudOn = false;
    if (this.hudOn && (a === 'open' || a === 'close')) this.light(hud.rightCol.querySelector('[data-a=open], [data-a=close]') || this.cur); // (the same button, renamed)
    if (!this.hudOn) this.enterScope();
  }

  // ------------------------------------------------------------------ route cards
  moveCard(dir) {
    if (dir !== 'up' && dir !== 'down') return;
    const r = this.game.route, i = Math.max(0, Math.min(r.cards.length - 1, r.hi + (dir === 'down' ? 1 : -1)));
    if (i !== r.hi) { this.game.highlightCard(i); audio.sfx('ui-click'); }
  }
  lightCard() {
    const r = this.game.route; if (!r.cards?.length) return;
    if (r.hi < 0) this.game.highlightCard(0);
    const e = this.hud.panel?.el.querySelector(`.rcard[data-i="${r.hi}"]`);
    if (e && e !== this.cur) this.light(e);
  }

  // ------------------------------------------------------------------ the globe
  /** Where the cursor is on the screen: over the point the camera orbits. */
  point() {
    const sp = this.game.screenOf(this.G.cam.focusVec().multiplyScalar(100), { skipOcclusion: true });
    return { x: sp.x, y: Math.max(70, Math.min(innerHeight - 110, sp.y + this.offY)) };
  }
  /** Zoom and tilt, on the globe and beside an open panel. */
  look(dt) {
    const cam = this.G.cam; if (cam.mode !== 'orbit') return;
    const z = pad.r2 - pad.l2; if (z) this.h.zoom(Math.exp(-z * ZOOM_RATE * dt));
    if (pad.ry) cam.tiltBy(-pad.ry * TILT_RATE * dt);
  }
  globe(dt) {
    const g = this.game, cam = this.G.cam;
    if (cam.mode !== 'orbit') { this.hideCursor(); return; }
    let x = pad.x, y = pad.y;
    if (pad.waitLetGo) x = y = 0;
    // a wipe across districts starts where the cross went down
    if (this.wiping && !pad.held[CROSS]) {
      const w = this.wiping; this.wiping = null;
      if (w.going) this.h.dragEnd(w.x, w.y, 0); else { const p = this.point(); this.h.tap(p.x, p.y, 0); }
      this.lookAt = 0;
    }
    if (x || y) {
      if (this.wiping && !this.wiping.going) { const p = this.point(); this.wiping.going = true; this.h.dragStart(p.x, p.y, 0); }
      const len = Math.hypot(x, y), k = SPIN * Math.pow(len, 0.6) * (this.under?.kind === 'station' && !this.wiping ? 0.55 : 1) * dt;
      const dx = x * k; let dy = y * k;
      // past the camera's reach (the poles) the cursor itself moves, and comes back first
      if (this.offY && this.offY * dy < 0) { const m = Math.sign(dy) * Math.min(Math.abs(dy), Math.abs(this.offY)); this.offY += m; dy -= m; }
      const lat = cam.lat; cam.drag(-dx, -dy, innerHeight); cam.apply();
      if (dy && Math.abs(cam.lat) >= 81.99 && Math.abs(lat) >= 81.99) this.offY = Math.max(-POLE, Math.min(POLE, this.offY + dy));
      this.still = 0;
      if (this.wiping) { const p = this.point(); this.h.drag(0, 0, p.x, p.y, 0); }
    } else if ((this.still += dt) < 1 && this.still > 0.05 && g.tool === 'route' && !cam.flight) this.settle(dt);
    if (cam.flight) this.offY = 0;
    const p = this.point();
    this.cursor.hidden = false;
    this.cursor.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px)`;
    if (this.t >= this.lookAt) { this.lookAt = this.t + LOOK_MS; this.lookUnder(p); }
  }
  /** The stick let go near a station: the globe eases round until it's under the cursor. */
  settle(dt) {
    const g = this.game, net = this.G.net, p = this.point(); let best = null, bd = MAGNET;
    for (const mk of net.markers || []) {
      if (!net.layerOn(mk.layer) || mk.inside) continue;
      const sp = g.screenOf(mk.pick || mk.pos, { sphere: mk.water ? 94 : 100 }); if (!sp.visible) continue;
      const d = Math.hypot(sp.x - p.x, sp.y - p.y); if (d < bd) { bd = d; best = sp; }
    }
    if (!best || bd < 2) return;
    const k = Math.min(1, dt * 9); this.G.cam.drag((p.x - best.x) * k, (p.y - best.y) * k, innerHeight); this.G.cam.apply();
  }
  /** What's under the cursor: its name beside it, its district outlined. The place tools show the mouse's own tip. */
  lookUnder(p) {
    const g = this.game, city = this.G.city;
    const pick = this.under = g.pickAt(p.x, p.y);
    const tool = g.tool !== 'route';
    if (tool) { if (!this.wiping?.going) g.hover(p.x, p.y); }
    const cell = !tool && pick?.kind === 'cell' ? pick.id : null;
    if (cell !== this.cell) { this.cell = cell; city.outlineCells('pad', cell == null ? null : [cell], '#ffffff', { opacity: 0.7 }); }
    let name = '';
    if (!tool && pick) {
      if (pick.kind === 'station') name = g.stationName(pick.id);
      else if (pick.kind === 'line') { const l = g.sim.lines().find((q) => q.id === pick.id); name = l ? `${g.lineName(l)} · ${Math.round((l.load || 0) * 100)}% full` : ''; }
      else name = g.cellLabel(pick.id);
    }
    const tag = this.cursor.lastChild; if (tag.textContent !== name) tag.textContent = name;
    tag.hidden = !name;
    this.cursor.className = pick?.kind === 'station' || pick?.kind === 'line' ? 'on' : '';
  }
  hideCursor() {
    if (this.cursor.hidden) return;
    this.cursor.hidden = true; this.under = null; this.lookAt = 0;
    if (this.cell != null) { this.cell = null; this.G.city.outlineCells('pad', null); }
    this.G.city.outlineCells('tool-hover', null); this.hud.tooltip(-1, -1, null);
  }
  endWipe() { const w = this.wiping; this.wiping = null; if (w?.going && this.game?.sim) this.h.dragEnd(w.x, w.y, 0); }

  /** The places the d-pad jumps between: those of the Places list, or where the tool in hand can be used. */
  targets() {
    const g = this.game, sim = g.sim;
    if (g.tool === 'green') return sim.cells((c) => c.demolished && !c.green && !c.stations?.length).map((c) => c.id);
    if (g.tool === 'station') { const k = g.stationKind || 'surface'; return sim.stationLayerLocked?.(k) ? [] : g.cells.filter((c) => !sim.placeStationBlock(c.id, k)).map((c) => c.id); }
    if (g.tool === 'demolish') return [];
    const p = sim.places(), t = g.story.tut, step = t && !t.waiting ? g.story.cur() : null;
    const tut = step?.cells ? step.cells(g.meta, g.story.ctx()) : [];
    return [...new Set([p.terminal.cell, ...[...p.stations, ...p.priority, ...p.peaks, ...p.atlantis].map((x) => x.cell), ...tut])];
  }
  jump(dir) {
    const cam = this.G.cam, g = this.game; if (cam.mode !== 'orbit') return;
    const n = cam.flight ? cam.flight.to.clone() : cam.focusVec();
    const north = UP.clone().addScaledVector(n, -n.y).normalize(), east = new THREE.Vector3().crossVectors(UP, n).normalize();
    const want = { up: north, down: north.clone().negate(), right: east, left: east.clone().negate() }[dir];
    const pick = (ids, max, minC) => {
      let best = null, bs = Infinity;
      for (const id of ids) {
        const p = new THREE.Vector3(...g.cells[id].pos), ang = n.angleTo(p); if (ang < 0.03 || ang > max) continue;
        const c = p.clone().addScaledVector(n, -p.dot(n)).normalize().dot(want); if (c < minC) continue;
        const score = ang * (1 + 2 * (1 - c)); if (score < bs) { bs = score; best = p; }
      }
      return best;
    };
    let to = pick(this.targets(), JUMP_MAX * DEG, 0.6);
    if (!to) { let at = 0, bd = -2; for (const c of g.cells) { const d = n.x * c.pos[0] + n.y * c.pos[1] + n.z * c.pos[2]; if (d > bd) { bd = d; at = c.id; } } to = pick(g.cells[at].neighbours, 9, 0.4); }
    if (!to) return;
    const dist = cam.flight ? cam.flight.d1 : cam.dist, tilt = cam.tiltManual;
    cam.flyTo(to, dist, 0.35); cam.flight.tilt1 = tilt;
    this.still = 1; audio.sfx('ui-click', { gain: 0.5 });
  }

  // ------------------------------------------------------------------ words on the screen
  drawLegend(s) {
    const g = this.game; let L = [];
    if (s.name === 'globe') {
      const tool = g.tool, what = this.under?.kind;
      const pickWord = tool === 'demolish' ? 'Demolish (hold to wipe)' : tool === 'green' ? 'Plant' : tool === 'station' ? 'Place' : what === 'line' ? 'See the line' : g.route.a != null ? 'Route to here' : 'Route from here';
      L = ['{bottom} ' + pickWord, g.route.a != null || tool !== 'route' || g.selection || this.hud.panel ? '{right} Back' : '{r1} Lines', '{top} Buttons', '{left} Places', '{l2}{r2} Zoom', '{dpad} Jump'];
    } else if (s.name === 'cards') L = ['{bottom} Build', '{right} Cancel', '{left} Plan it', this.warned() ? '{top} Warning' : '{top} Details'];
    else if (s.name === 'hud') L = ['{bottom} Press', '{right} Back', '{top} Next buttons', g.selection?.kind === 'line' ? '{r1} Next line' : '{left} Places'];
    else if (s.root) {
      L = ['{bottom} Choose'];
      if (!['title', 'result', 'finale'].includes(s.name)) L.push('{right} Back');
      if (s.name === 'howto' || s.name === 'merit') L.push('{l1}{r1} Pages');
      if (['howto', 'settings', 'merit', 'slots', 'setup', 'charters'].includes(s.name)) L.push('{rs} Scroll');
    }
    const key = L.join('·');
    if (this.legend.dataset.key !== key) { this.legend.dataset.key = key; this.legend.innerHTML = L.map((x) => `<span>${btns(x)}</span>`).join(''); }
    this.legend.className = ['globe', 'hud', 'cards'].includes(s.name) ? 'play' : s.name === 'title' ? 'title' : '';
    this.legend.hidden = !L.length;
  }
  titleNote() {
    if (!this.note) return;
    // browsers keep a page silent until a key or a click, and some don't count a controller's button as one
    const silent = padOn() && navigator.userActivation && !navigator.userActivation.hasBeenActive;
    const text = silent ? 'Press any key or click once for sound' : pad.seen ? '' : 'Controller? Press any button';
    if (this.note.textContent !== text) this.note.textContent = text;
    this.note.hidden = !text;
  }
  lostNote(on) {
    if (!on && !this.lost) return;
    this.lost = on; document.querySelector('.pad-lost')?.remove();
    const head = document.querySelector('#pause:not([hidden]) .panel-head');
    if (on && head) { const p = document.createElement('p'); p.className = 'pad-lost'; p.setAttribute('role', 'alert'); p.textContent = 'Controller disconnected'; head.after(p); }
  }
}
