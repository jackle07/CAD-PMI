// Turns, moves and zooms the camera around a 3D model with no fixed upright axis, so that the model can be turned
// over the top and rolled. Left drag turns; a drag that starts near the edge of the view rolls. Right drag, or
// Ctrl/Shift with the left button, moves. The wheel and the middle button zoom. Two fingers move, zoom and roll.
// It has the parts of OrbitControls that this app uses: enabled, target, update() and the start, change and end events.
import * as THREE from 'three';

const ROUND = 0.9; // a drag that starts outside this part of the half height or width rolls

export class FreeControls extends THREE.EventDispatcher {
  // area(e) gives the part of the element that holds the view under the mouse: { left, top, width, height } on the page.
  constructor(camera, dom, { area = () => dom.getBoundingClientRect() } = {}) {
    super();
    this.camera = camera;
    this.dom = dom;
    this.area = area;
    this.target = new THREE.Vector3();
    this.enabled = true;
    this.enableDamping = false;
    this.dampingFactor = 0.1;
    this.turn = new THREE.Vector3(); // still to be turned about the screen's right, up and towards the viewer
    this.shift = new THREE.Vector2(); // still to be moved, in view heights
    this.zoom = 1;
    this.pointers = new Map();
    this.mode = null;
    this.last = { p: new THREE.Vector3(Infinity), q: new THREE.Quaternion() };
    dom.style.touchAction = 'none';
    dom.addEventListener('pointerdown', (e) => this.down(e));
    dom.addEventListener('pointermove', (e) => this.move(e));
    dom.addEventListener('pointerup', (e) => this.up(e));
    dom.addEventListener('pointercancel', (e) => this.up(e));
    dom.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); }); // no scrolling by the browser
    dom.addEventListener('contextmenu', (e) => { if (this.enabled) e.preventDefault(); });
    dom.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
    this.ring = document.createElement('div');
    this.ring.className = 'roll-ring';
  }

  stop() { this.turn.set(0, 0, 0); this.shift.set(0, 0); this.zoom = 1; }

  down(e) {
    if (!this.enabled) return;
    if (e.pointerType !== 'touch') this.pointers.clear();
    if (this.pointers.size >= 2) return;
    this.pointers.set(e.pointerId, [e.clientX, e.clientY]);
    this.dom.setPointerCapture(e.pointerId);
    const r = this.box = this.area(e);
    this.stop();
    if (e.pointerType === 'touch') this.mode = this.pointers.size === 2 ? 'fingers' : 'turn';
    else if (e.button === 2 || (e.button === 0 && (e.ctrlKey || e.metaKey || e.shiftKey))) this.mode = 'move';
    else if (e.button === 1) this.mode = 'zoom';
    else if (e.button === 0) this.mode = Math.hypot(...this.fromMiddle(e.clientX, e.clientY)) > (Math.min(r.width, r.height) / 2) * ROUND ? 'roll' : 'turn';
    else { this.pointers.clear(); return; }
    this.dispatchEvent({ type: 'start' });
  }

  fromMiddle(x, y) { const r = this.box; return [x - r.left - r.width / 2, r.top + r.height / 2 - y]; }

  move(e) {
    const was = this.pointers.get(e.pointerId);
    if (!was || !this.enabled) return;
    const now = [e.clientX, e.clientY];
    const [dx, dy] = [now[0] - was[0], now[1] - was[1]];
    const h = this.box.height || 1;
    if (this.mode === 'turn') { this.turn.x -= (2 * Math.PI * dy) / h; this.turn.y -= (2 * Math.PI * dx) / h; }
    else if (this.mode === 'roll') {
      if (dx || dy) this.showRing();
      this.turn.z -= this.angle(this.fromMiddle(...was), this.fromMiddle(...now));
    } else if (this.mode === 'move') { this.shift.x -= dx / h; this.shift.y += dy / h; }
    else if (this.mode === 'zoom') this.zoom *= Math.exp(dy * 0.005);
    else if (this.mode === 'fingers' && this.pointers.size === 2) {
      const other = [...this.pointers].find(([id]) => id !== e.pointerId)[1];
      const [a, b] = [was, now].map((p) => [p[0] - other[0], other[1] - p[1]]);
      this.zoom *= Math.hypot(...a) / (Math.hypot(...b) || 1);
      this.turn.z -= this.angle(a, b);
      this.shift.x -= dx / 2 / h;
      this.shift.y += dy / 2 / h;
    }
    this.pointers.set(e.pointerId, now);
  }

  angle(a, b) { return Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]); }

  showRing() { // the circle to drag around while rolling
    if (this.ring.isConnected) return;
    const [r, host] = [this.box, this.dom.parentElement.getBoundingClientRect()];
    const d = Math.min(r.width, r.height) * ROUND;
    Object.assign(this.ring.style, { width: `${d}px`, height: `${d}px`, left: `${r.left - host.left + (r.width - d) / 2}px`, top: `${r.top - host.top + (r.height - d) / 2}px` });
    this.dom.parentElement.append(this.ring);
  }

  up(e) {
    if (!this.pointers.delete(e.pointerId)) return;
    if (this.dom.hasPointerCapture(e.pointerId)) this.dom.releasePointerCapture(e.pointerId);
    this.ring.remove();
    this.mode = this.pointers.size ? 'turn' : null; // one finger is still down
    if (!this.mode) this.dispatchEvent({ type: 'end' });
  }

  wheel(e) {
    if (!this.enabled || (this.mode && this.mode !== 'turn')) return;
    e.preventDefault();
    const step = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1) * (e.ctrlKey && Math.abs(e.deltaY) < 50 ? 10 : 1);
    this.dispatchEvent({ type: 'start' });
    this.zoom *= 0.95 ** (-step * 0.01);
    this.dispatchEvent({ type: 'end' });
  }

  // Call once for every picture. Also takes over a camera position or target that was set from outside.
  update() {
    const { camera, target, turn, shift } = this;
    const part = this.enableDamping ? this.dampingFactor : 1;
    const eye = camera.position.clone().sub(target);
    if (eye.lengthSq() < 1e-18) eye.set(0, 0, 1);
    const back = eye.clone().normalize();
    const upward = camera.up.clone().addScaledVector(back, -camera.up.dot(back));
    if (upward.lengthSq() < 1e-8) { upward.set(0, 0, Math.abs(back.z) < 0.9 ? -1 : 0); if (!upward.z) upward.y = 1; upward.addScaledVector(back, -upward.dot(back)); }
    upward.normalize();
    const right = upward.clone().cross(back);
    if (turn.lengthSq() > 1e-14) {
      const axis = right.clone().multiplyScalar(turn.x).addScaledVector(upward, turn.y).addScaledVector(back, turn.z);
      const angle = axis.length();
      const q = new THREE.Quaternion().setFromAxisAngle(axis.divideScalar(angle), angle * part);
      eye.applyQuaternion(q);
      upward.applyQuaternion(q);
      right.applyQuaternion(q);
    }
    eye.multiplyScalar(this.zoom);
    if (shift.lengthSq() > 1e-14) {
      const high = 2 * eye.length() * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
      target.addScaledVector(right, shift.x * high * part).addScaledVector(upward, shift.y * high * part);
    }
    this.zoom = 1;
    if (this.enableDamping) { turn.multiplyScalar(1 - part); shift.multiplyScalar(1 - part); } else this.stop();
    camera.up.copy(upward);
    camera.position.copy(target).add(eye);
    camera.lookAt(target);
    const { p, q } = this.last;
    if (p.distanceToSquared(camera.position) > 1e-12 || 1 - Math.abs(q.dot(camera.quaternion)) > 1e-10) {
      p.copy(camera.position);
      q.copy(camera.quaternion);
      this.dispatchEvent({ type: 'change' });
      return true;
    }
    return false;
  }
}
