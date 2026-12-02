(() => {
  'use strict';

  const W = 512, H = 288;
  const pitch = { left: 28, right: 484, top: 29, bottom: 260, mid: 144, mouth: 26 };
  const ballRadius = 4.25, sweepWindow = 180;
  const paper = { left: 14, right: 498, top: 14, bottom: 274 };
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
  const modes = new Set(['football', 'ink', 'rally']);
  const directions = { ArrowUp: [0, -1], KeyW: [0, -1], ArrowDown: [0, 1], KeyS: [0, 1],
    ArrowLeft: [-1, 0], KeyA: [-1, 0], ArrowRight: [1, 0], KeyD: [1, 0] };

  function layer(canvas) {
    const result = canvas.ownerDocument.createElement('canvas');
    result.width = W;
    result.height = H;
    return result;
  }

  function rect(c, color, x, y, w, h) {
    c.fillStyle = color;
    c.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  }

  function border(c, color, x, y, w, h) {
    rect(c, color, x, y, w, 1);
    rect(c, color, x, y + h - 1, w, 1);
    rect(c, color, x, y, 1, h);
    rect(c, color, x + w - 1, y, 1, h);
  }

  // Integer circles keep the pitch markings and the ball in the same pixel grid.
  function ring(c, color, cx, cy, r) {
    let x = r, y = 0, error = 1 - r;
    c.fillStyle = color;
    while (x >= y) {
      for (const [dx, dy] of [[x,y],[y,x],[-y,x],[-x,y],[-x,-y],[-y,-x],[y,-x],[x,-y]]) {
        c.fillRect(cx + dx, cy + dy, 1, 1);
      }
      y++;
      if (error < 0) error += 2 * y + 1;
      else { x--; error += 2 * (y - x) + 1; }
    }
  }

  function flecks(c, count, colors, x, y, w, h) {
    let seed = 9413;
    const next = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
    for (let i = 0; i < count; i++) {
      rect(c, colors[i % colors.length], x + next() * (w - 2), y + next() * (h - 1), i % 11 ? 1 : 2, 1);
    }
  }

  function drawPitch(c) {
    rect(c, '#142920', 0, 0, W, H);
    rect(c, '#1d3a2b', 9, 9, W - 18, H - 18);
    for (let i = 0; i < 12; i++) rect(c, i % 2 ? '#30533c' : '#355a40', 16 + 40 * i, 16, 40, 256);
    flecks(c, 2400, ['#426449', '#264b35', '#3b6044'], 16, 17, 480, 255);
    const line = '#a4b399';
    border(c, line, pitch.left, pitch.top, 457, 232);
    rect(c, line, 256, pitch.top, 1, 232);
    ring(c, line, 256, 144, 31);
    rect(c, '#dfdcc1', 255, 143, 3, 3);
    for (const side of [-1, 1]) {
      const goal = side === -1 ? pitch.left : pitch.right;
      border(c, line, side === -1 ? goal : goal - 58, 85, 59, 119);
      border(c, line, side === -1 ? goal : goal - 22, 114, 23, 61);
      rect(c, line, goal - side * 42, 143, 2, 2);
      const net = side === -1 ? goal - 10 : goal;
      rect(c, '#243c31', net, 118, 11, 53);
      for (let i = 0; i < 10; i += 3) rect(c, '#6d8273', net + i, 118, 1, 53);
      for (let i = 0; i < 53; i += 4) rect(c, '#6d8273', net, 118 + i, 11, 1);
      border(c, '#d5d5b8', net, 117, 11, 55);
      for (const cy of [pitch.top, pitch.bottom]) {
        rect(c, '#c5bc88', goal, cy - 5, 1, 6);
        rect(c, '#e1a165', goal + 1, cy - 5, 3, 2);
      }
    }
    // A groundskeeper's bench and spare training cones sit off the field.
    rect(c, '#172f25', 70, 263, 39, 4);
    rect(c, '#a18b69', 69, 262, 39, 2);
    rect(c, '#6d6952', 72, 264, 2, 3);
    rect(c, '#6d6952', 103, 264, 2, 3);
    for (const x of [417, 424, 431]) {
      rect(c, '#b37b51', x, 265, 4, 2);
      rect(c, '#d29866', x + 1, 263, 2, 3);
    }
  }

  function drawPaper(c) {
    rect(c, '#232823', 0, 0, W, H);
    rect(c, '#141a16', 16, 17, 485, 260);
    rect(c, '#ded9c2', 14, 14, 484, 260);
    flecks(c, 1850, ['#d6d1ba', '#e5e0ca', '#dad5bd'], 15, 15, 482, 258);
    for (let x = 32; x < 490; x += 16) for (let y = 32; y < 266; y += 16) rect(c, '#c1bfac', x, y, 1, 1);
  }

  function drawCourt(c) {
    rect(c, '#181820', 0, 0, W, H);
    rect(c, '#242333', 16, 16, 480, 256);
    flecks(c, 1500, ['#292838', '#222231'], 17, 17, 478, 254);
    border(c, '#756e81', 17, 17, 478, 254);
    for (let y = 26; y < 264; y += 11) rect(c, '#706779', 255, y, 2, 5);
    for (let x = 40; x < 485; x += 12) {
      rect(c, '#474354', x, 12, 1, x % 24 ? 2 : 4);
      rect(c, '#474354', x, 273, 1, x % 24 ? 2 : 4);
    }
  }

  class PlayroomEngine {
    constructor(canvas, onStatus = () => {}) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d', { alpha: false });
      this.onStatus = onStatus;
      this.bg = layer(canvas);
      this.paperMarks = layer(canvas);
      this.pen = this.paperMarks.getContext('2d');
      this.pen.lineCap = this.pen.lineJoin = 'round';
      this.host = canvas.ownerDocument.defaultView;
      canvas.width = W;
      canvas.height = H;
      canvas.style.imageRendering = 'pixelated';
      canvas.style.touchAction = 'none';
      if (canvas.tabIndex < 0) canvas.tabIndex = 0;
      this.listeners = [];
      this.keys = new Set();
      this.paused = false;
      this.disposed = false;
      this.raf = null;
      this.lastTick = 0;
      this.inputTime = 0;
      this.mode = '';
      this.ink = '#f2ca66';
      this.pace = 1;
      this.tick = this.tick.bind(this);
      for (const type of ['pointerenter', 'pointerdown', 'pointermove']) this.listen(canvas, type, e => this.pointer(e));
      for (const type of ['pointerleave', 'pointercancel', 'lostpointercapture']) this.listen(canvas, type, e => this.leave(e));
      this.listen(canvas, 'pointerup', e => {
        if (e.pointerType !== 'mouse') this.leave(e);
        else if (this.pointerId === e.pointerId) this.pointerId = null;
      });
      this.listen(canvas, 'keydown', e => this.key(e, true));
      this.listen(canvas, 'keyup', e => this.key(e, false));
      this.listen(canvas, 'blur', () => { this.releaseInput(); this.wake(); });
      this.configure({ mode: 'football' });
    }

    listen(target, type, handler) {
      target.addEventListener(type, handler);
      this.listeners.push(() => target.removeEventListener(type, handler));
    }

    now() { return this.host.performance.now(); }

    configure({ mode = this.mode, ink = this.ink, pace = this.pace } = {}) {
      if (this.disposed) return;
      if (/^#[\da-f]{6}$/i.test(ink)) this.ink = ink;
      if (Number.isFinite(pace)) this.pace = clamp(pace, 0.5, 2);
      if (modes.has(mode) && mode !== this.mode) {
        this.mode = mode;
        this.canvas.style.cursor = mode === 'football' ? 'default' : '';
        const c = this.bg.getContext('2d');
        ({ football: drawPitch, ink: drawPaper, rally: drawCourt })[mode](c);
        this.restart(false);
      } else this.paint();
    }

    releaseInput() {
      this.keys.clear();
      this.previous = null;
      this.pointerId = null;
      this.cursor = null;
      this.showTip = false;
      this.ballTrace = [];
    }

    cancelFrame() {
      if (this.raf !== null) this.host.cancelAnimationFrame(this.raf);
      this.raf = null;
      this.lastTick = 0;
    }

    setPaused(value) {
      if (this.disposed || this.paused === Boolean(value)) return;
      this.paused = Boolean(value);
      this.releaseInput();
      this.cancelFrame();
      this.ballTime = this.paused ? null : this.now();
      this.paint();
      if (!this.paused && this.mode === 'football' && this.ballMoving()) this.wake();
    }

    reset() { if (!this.disposed) this.restart(true); }

    restart(clearInk) {
      this.cancelFrame();
      this.releaseInput();
      if (clearInk && this.mode === 'ink') this.pen.clearRect(0, 0, W, H);
      this.ball = { x: 256, y: 144, vx: 0, vy: 0 };
      this.player = this.rival = 144;
      this.left = this.right = 0;
      this.goalHold = 0;
      this.lastKick = -Infinity;
      this.ballTime = null;
      this.serve = -1;
      this.spin = 0;
      this.turf = [];
      this.inputTime = -Infinity;
      this.status = '';
      this.announce();
      this.paint();
    }

    announce() {
      const status = this.mode === 'football' ? 'Goals ' + this.left + ' – ' + this.right
        : this.mode === 'rally' ? 'You ' + this.left + ' · Rival ' + this.right : 'Ink on paper';
      if (status !== this.status) { this.status = status; this.onStatus(status); }
    }

    point(e, b = this.canvas.getBoundingClientRect()) {
      if (!b.width || !b.height) return null;
      return { x: clamp((e.clientX - b.left) * W / b.width, 0, W), y: clamp((e.clientY - b.top) * H / b.height, 0, H) };
    }

    pointer(e) {
      if (this.disposed || this.paused || e.isPrimary === false || (this.pointerId != null && e.pointerId !== this.pointerId)) return;
      if (e.pointerType === 'touch' && e.type === 'pointerenter') return;
      if (e.type === 'pointerdown') {
        this.canvas.focus({ preventScroll: true });
        this.pointerId = e.pointerId;
        if (e.pointerType !== 'mouse') this.canvas.setPointerCapture?.(e.pointerId);
      }
      const bounds = this.canvas.getBoundingClientRect();
      const pos = this.point(e, bounds);
      if (!pos) return;
      this.showTip = e.pointerType === 'touch' || e.pointerType === 'pen';
      if (this.mode === 'football' && e.type === 'pointermove') {
        const samples = e.getCoalescedEvents?.() ?? [];
        // A curve around the ball must not become a straight chord through it.
        // After a very long event backlog, restart at the first retained point.
        if (samples.length > 32) this.previous = null;
        const now = this.now();
        for (let i = Math.max(0, samples.length - 32); i < samples.length; i++) {
          const s = samples[i];
          if (!Number.isFinite(s.timeStamp) || s.timeStamp < now - sweepWindow || s.timeStamp > now) continue;
          const at = Math.max(s.timeStamp, this.previous?.t ?? 0, this.ballMoving() ? this.ballTime ?? 0 : 0);
          this.movePointer(this.point(s, bounds), s.pressure, false, at);
        }
      }
      this.movePointer(pos, e.pressure, e.type === 'pointerdown');
    }

    // Passive desktop input uses the same top-left coordinates as canvas input.
    setPointer(x, y) {
      if (this.disposed || this.paused) return;
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) {
        this.clearPointer();
        return;
      }
      const pos = { x: x * W, y: y * H };
      if (this.previous?.x === pos.x && this.previous.y === pos.y) return;
      this.showTip = false;
      this.movePointer(pos, 0.4, false);
    }

    movePointer(pos, pressure, down, t = this.now()) {
      const prev = this.previous;
      this.inputTime = t;
      this.cursor = pos;
      if (this.mode === 'football') this.footballPointer(pos, t);
      else this.previous = { ...pos, t };
      if (this.mode === 'ink') {
        if (prev) this.mark(prev, pos, pressure);
        else if (down) this.mark(pos, pos, pressure);
      }
      if (this.mode === 'rally') this.player = clamp(pos.y, 39, H - 39);
      this.wake();
    }

    // A successful stationary poll bounds the next sweep even after a long rest.
    // Advance the ball to that observation without waking the field or supplying an impulse.
    confirmPointer() {
      if (this.mode !== 'football' || this.paused || this.disposed || !this.previous) return;
      const t = this.now();
      this.advanceFootball(t);
      this.previous = { ...this.cursor, t };
      this.ballTrace = [{ ...this.ball, t }];
    }

    leave(e) {
      if (this.pointerId != null && e.pointerId !== this.pointerId) return;
      this.clearPointer();
    }

    clearPointer() {
      if (!this.cursor && !this.previous && this.pointerId == null) return;
      this.pointerId = null;
      this.previous = null;
      this.cursor = null;
      this.ballTrace.length = 0;
      this.wake();
    }

    mark(from, to, pressure) {
      const c = this.pen;
      c.save();
      c.beginPath();
      c.rect(paper.left, paper.top, paper.right - paper.left, paper.bottom - paper.top);
      c.clip();
      c.strokeStyle = c.fillStyle = this.ink;
      c.lineWidth = (1.7 + clamp(Number(pressure) || 0.4, 0, 1) * 2.6) * this.pace;
      if (from.x === to.x && from.y === to.y) {
        c.beginPath(); c.arc(to.x, to.y, c.lineWidth / 2, 0, Math.PI * 2); c.fill();
      } else {
        c.beginPath(); c.moveTo(from.x, from.y); c.lineTo(to.x, to.y); c.stroke();
      }
      c.restore();
    }

    footballPointer(pos, t) {
      this.advanceFootball(t);
      const a = this.previous;
      if (a && t - a.t <= sweepWindow) {
        // Accumulate fine trackpad motion; stationary sensor jitter cannot kick.
        if (Math.hypot(pos.x - a.x, pos.y - a.y) < 0.75) return;
        if (!this.goalHold && t > a.t) this.sweep(a, pos, t);
      }
      this.previous = { ...pos, t };
      this.ballTrace = [{ ...this.ball, t }];
    }

    sweep(a, b, t) {
      const duration = t - a.t, dx = b.x - a.x, dy = b.y - a.y;
      const tipVX = dx * 1000 / Math.max(4, duration), tipVY = dy * 1000 / Math.max(4, duration);
      const path = this.ballTrace;
      if (!path.length) return;
      if (path[path.length - 1].t < t) path.push({ ...this.ball, t });
      for (let i = 1; i < path.length; i++) {
        const start = path[i - 1], end = path[i];
        const first = (start.t - a.t) / duration, span = (end.t - start.t) / duration;
        const rx = start.x - (a.x + dx * first), ry = start.y - (a.y + dy * first);
        const sx = dx * span - (end.x - start.x), sy = dy * span - (end.y - start.y);
        const distance = rx * rx + ry * ry - ballRadius * ballRadius;
        const approach = rx * sx + ry * sy, length = sx * sx + sy * sy;
        // First entry of the moving tip into the moving ball, over this physical
        // substep. Starting inside or moving away cannot strike the far side.
        const discriminant = approach * approach - length * distance;
        if (distance < -1e-7 || approach <= 0 || discriminant <= 0) continue;
        const hit = Math.max(0, distance) / (approach + Math.sqrt(discriminant));
        if (hit > 1) continue;
        const nx = (rx - sx * hit) / ballRadius, ny = (ry - sy * hit) / ballRadius;
        const tipSpeed = tipVX * nx + tipVY * ny;
        const closing = tipSpeed / this.pace - (start.vx * nx + start.vy * ny);
        if (tipSpeed < 8 || closing <= 0) continue;
        // A moving ball can meet the cursor. Only its inward stroke supplies
        // impulse; preserve the ball's existing tangential momentum.
        const impulse = Math.min(495, closing * 0.9, tipSpeed / this.pace * 1.25);
        const vx = start.vx + impulse * nx, vy = start.vy + impulse * ny;
        const speed = Math.hypot(vx, vy);
        if (speed < 0.01) continue;
        const impactTime = start.t + hit * (end.t - start.t);
        this.ball.x = start.x + (end.x - start.x) * hit;
        this.ball.y = start.y + (end.y - start.y) * hit;
        this.kick(vx / speed, vy / speed, Math.min(510, speed), impactTime);
        this.advanceFootball(t);
        return;
      }
    }

    advanceFootball(t) {
      if (this.ballTime != null && t < this.ballTime) return;
      const elapsed = this.ballTime == null ? 0 : Math.min(100, Math.max(0, t - this.ballTime));
      this.ballTime = t;
      if (!elapsed || !this.ballMoving()) return;
      // Keep a bounded path only while a tip sample could still cross it.
      const track = this.previous && t - this.previous.t <= sweepWindow;
      const steps = Math.ceil(elapsed * this.pace * 0.12);
      const dt = elapsed * this.pace / (1000 * steps);
      for (let i = 1; i <= steps; i++) {
        this.roll(dt);
        if (track && this.previous) {
          if (this.ballTrace.length === 64) this.ballTrace = this.ballTrace.filter((_, j) => j % 2 === 0);
          this.ballTrace.push({ ...this.ball, t: t - elapsed + elapsed * i / steps });
        }
      }
    }

    kick(x, y, speed, t) {
      this.ball.vx = x * speed;
      this.ball.vy = y * speed;
      this.lastKick = t;
      this.ballTime = t;
      this.turf = [0, 1, 2, 3].map(i => {
        const lateral = (i - 1.5) * 9;
        return { x: this.ball.x - 3*x, y: this.ball.y - 3*y, age: 0,
          vx: -x * speed * (0.045 + 0.012*i) - y*lateral,
          vy: -y * speed * (0.045 + 0.012*i) + x*lateral };
      });
    }

    key(e, down) {
      if (this.disposed || this.paused || (!directions[e.code] && e.code !== 'Space') || e.altKey || e.metaKey || e.ctrlKey) return;
      e.preventDefault();
      if (!down) { this.keys.delete(e.code); return; }
      this.inputTime = this.now();
      if (e.repeat) return;
      this.keys.add(e.code);
      this.previous = null;
      this.showTip = true;
      if (!this.cursor) this.cursor = this.mode === 'football' ? { x: this.ball.x - ballRadius, y: this.ball.y } : { x: 256, y: this.player };
      if (e.code === 'Space') {
        if (this.mode === 'football' && !this.goalHold) {
          const dx = this.ball.x - this.cursor.x, dy = this.ball.y - this.cursor.y, len = Math.hypot(dx,dy);
          if (len <= ballRadius + 0.5) this.kick(len > 1 ? dx/len : 1, len > 1 ? dy/len : 0, 335, this.inputTime);
        } else if (this.mode === 'ink') this.mark(this.cursor, this.cursor, 0.55);
      }
      this.wake();
    }

    wake() {
      if (this.paused || this.disposed || this.raf !== null) return;
      this.raf = this.host.requestAnimationFrame(this.tick);
    }

    ballMoving() { return Boolean(this.goalHold || this.ball.vx || this.ball.vy); }

    tick(t) {
      this.raf = null;
      if (this.disposed || this.paused) return;
      const elapsed = this.lastTick ? t - this.lastTick : 1000 / 30;
      if (elapsed < 1000 / 30 - 1) { this.wake(); return; }
      const dt = Math.min(elapsed / 1000, 0.065);
      this.lastTick = t;
      let dx = 0, dy = 0;
      for (const key of this.keys) { const d = directions[key]; if (d) { dx += d[0]; dy += d[1]; } }
      if ((dx || dy) && this.cursor) {
        const len = Math.hypot(dx,dy), a = this.cursor;
        this.cursor = { x: clamp(a.x + dx/len*dt*160, 3, W-3), y: clamp(a.y + dy/len*dt*160, 3, H-3) };
        if (this.mode === 'ink' && this.keys.has('Space')) this.mark(a, this.cursor, 0.55);
        if (this.mode === 'football') {
          if (!this.previous) this.footballPointer(a, Math.max(this.ballTime ?? 0, t - dt * 1000));
          this.footballPointer(this.cursor, t);
        }
        if (this.mode === 'rally') this.player = clamp(this.cursor.y,39,H-39);
        this.inputTime = t;
      }
      const rallyAwake = this.mode === 'rally' && t - this.inputTime < 10000;
      // Short substeps preserve swept contacts at 2× pace and after a slow frame.
      const step = dt * this.pace / 4;
      if (this.mode === 'football') this.advanceFootball(t);
      for (let i = 0; i < 4; i++) {
        if (rallyAwake) this.rally(step);
      }
      this.paint();
      if (dx || dy || rallyAwake || (this.mode === 'football' && this.ballMoving())) this.wake();
      else this.lastTick = 0;
    }

    roll(dt) {
      for (const leaf of this.turf) {
        leaf.x += leaf.vx * dt;
        leaf.y += leaf.vy * dt;
        leaf.age += dt;
      }
      if (this.goalHold) {
        this.goalHold = Math.max(0, this.goalHold - dt);
        if (!this.goalHold) {
          this.ball.x = 256;
          this.ball.y = pitch.mid;
          this.previous = null;
          this.ballTrace.length = 0;
        }
        return;
      }
      const b = this.ball, drag = Math.exp(-1.38 * dt);
      const spinDirection = Math.sign(Math.abs(b.vx) >= Math.abs(b.vy) ? b.vx : b.vy);
      this.spin = (this.spin + Math.hypot(b.vx, b.vy) * spinDirection * dt / 4) % (2 * Math.PI);
      b.x += b.vx * dt; b.y += b.vy * dt; b.vx *= drag; b.vy *= drag;
      if (b.y < pitch.top+4 || b.y > pitch.bottom-4) { b.y = clamp(b.y,pitch.top+4,pitch.bottom-4); b.vy *= -0.74; }
      if (b.x < pitch.left+4 || b.x > pitch.right-4) {
        if (Math.abs(b.y-pitch.mid) < pitch.mouth-3) {
          if (b.x < pitch.left-3 || b.x > pitch.right+3) {
            if (b.x < pitch.left) this.right++; else this.left++;
            this.goalHold = 0.85;
            b.vx = b.vy = 0;
            this.announce();
          }
        } else { b.x = clamp(b.x,pitch.left+4,pitch.right-4); b.vx *= -0.72; }
      }
      if (Math.hypot(b.vx,b.vy) < 3.5) b.vx = b.vy = 0;
    }

    rally(dt) {
      const b = this.ball, aiSpeed = 116;
      const aim = b.vx > 0 ? b.y + 9 * Math.sin(b.x/53) : 144;
      this.rival += clamp(aim-this.rival,-aiSpeed*dt,aiSpeed*dt);
      this.rival = clamp(this.rival,39,H-39);
      if (this.goalHold > 0) { this.goalHold = Math.max(0,this.goalHold-dt); return; }
      if (!b.vx) { b.vx = this.serve * 153; b.vy = (this.left+this.right)%2 ? 46 : -37; }
      const old = b.x;
      b.x += b.vx*dt; b.y += b.vy*dt;
      if (b.y < 21 || b.y > 267) { b.y=clamp(b.y,21,267); b.vy *= -1; }
      const hitLeft = b.vx < 0 && old >= 35 && b.x <= 35;
      const hitRight = b.vx > 0 && old <= 477 && b.x >= 477;
      if (hitLeft || hitRight) {
        const offset = (b.y-(hitLeft ? this.player : this.rival))/21;
        if (Math.abs(offset) <= 1.1) {
          const angle = clamp(offset,-1,1)*0.9, speed = Math.min(325,Math.hypot(b.vx,b.vy)*1.065);
          b.x = hitLeft ? 35 : 477; b.vx = Math.cos(angle)*speed*(hitLeft ? 1 : -1); b.vy=Math.sin(angle)*speed;
        }
      }
      if (b.x < 12 || b.x > 500) {
        if (b.x > 500) this.left++; else this.right++;
        this.serve = b.x > 500 ? -1 : 1;
        Object.assign(b,{x:256,y:144,vx:0,vy:0});
        this.goalHold=0.8; this.announce();
      }
    }

    paint() {
      const c=this.ctx;
      c.drawImage(this.bg,0,0);
      const b=this.ball;
      if (!b) return;
      if (this.mode === 'ink') {
        c.drawImage(this.paperMarks,0,0);
        if (this.cursor) {
          const {x,y}=this.cursor;
          rect(c,this.ink,x-5,y,3,1); rect(c,this.ink,x+3,y,3,1);
          rect(c,this.ink,x,y-5,1,3); rect(c,this.ink,x,y+3,1,3);
        }
      } else if (this.mode === 'football') {
        if (this.cursor && this.showTip) {
          const {x,y}=this.cursor;
          rect(c,'#eed4a1',x,y,1,1);rect(c,this.ink,x+1,y+1,2,3);rect(c,this.ink,x+2,y+3,3,2);
        }
        for (const leaf of this.turf) {
          if (leaf.age < 0.34) rect(c, '#91a16b', leaf.x, leaf.y - 3*Math.sin(leaf.age/0.34*Math.PI), 2, 1);
        }
        rect(c,'#274936',b.x-3,b.y+4,8,2);
        rect(c,this.ink,b.x-3,b.y-4,6,9);rect(c,this.ink,b.x-4,b.y-2,8,5);
        rect(c,'#ece5c8',b.x-2,b.y-4,3,1);
        const patchX = Math.sin(this.spin) * 2, patchY = Math.cos(this.spin) * 1.2;
        rect(c,'#37453a',b.x-1+patchX,b.y-1+patchY,3,2);
        rect(c,'#617262',b.x+1-patchX,b.y-2-patchY,2,2);rect(c,'#66745c',b.x-3,b.y+2,2,2);
      } else {
        rect(c,'#8e644e',27,this.player-19,5,39);rect(c,this.ink,28,this.player-18,5,37);
        rect(c,'#738c84',480,this.rival-19,5,39);rect(c,'#bfceab',479,this.rival-18,5,37);
        const speed=Math.hypot(b.vx,b.vy);
        if (speed) for (let i=3;i>=1;i--) rect(c,['','#9a857d','#685d65','#463e51'][i],b.x-b.vx/speed*i*3-1,b.y-b.vy/speed*i*3-1,3,3);
        rect(c,this.ink,b.x-2,b.y-2,5,5);rect(c,'#ebddc0',b.x-2,b.y-2,3,1);
      }
    }

    dispose() {
      if (this.disposed) return;
      this.disposed = true;
      this.cancelFrame();
      this.releaseInput();
      for (const off of this.listeners) off();
      this.listeners.length = 0;
      for (const l of [this.bg,this.paperMarks]) { l.width=1; l.height=1; }
    }
  }

  window.PlayroomEngine = PlayroomEngine;
})();
