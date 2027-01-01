// Run with: node snake/test.js
// Drives the actual game code from index.html with a stubbed DOM/canvas.
const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const code = html.match(/<script>([\s\S]*)<\/script>/)[1];

let now = 0;
let raf = null;
let arcs = [];
let keydown = null;
const listeners = {};
const docListeners = {};

function el(extra = {}) {
  return Object.assign({
    textContent: '',
    innerHTML: '',
    style: {},
    classList: {
      _set: new Set(),
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
      contains(c) { return this._set.has(c); }
    },
    addEventListener(ev, fn) { listeners[ev + ':' + (extra.id || '')] = fn; }
  }, extra);
}

const ctx = {
  fillStyle: '', shadowColor: '', shadowBlur: 0, font: '', textAlign: '', textBaseline: '',
  fillRect() {}, beginPath() {}, fill() {}, fillText() {},
  arc(x, y, r) { arcs.push({ x, y, r, style: String(this.fillStyle) }); }
};

const canvas = el({ id: 'game', width: 750, height: 1000, getContext: () => ctx,
  addEventListener(ev, fn) { listeners['canvas:' + ev] = fn; } });
const elements = {
  game: canvas,
  score: el({ id: 'score' }),
  best: el({ id: 'best' }),
  overlay: el({ id: 'overlay' }),
  overlayTitle: el({ id: 'overlayTitle' }),
  overlayText: el({ id: 'overlayText' }),
  pauseBtn: el({ id: 'pauseBtn' }),
  restartBtn: el({ id: 'restartBtn' }),
  resumeBtn: el({ id: 'resumeBtn' })
};

global.document = {
  getElementById: id => elements[id],
  hidden: false,
  addEventListener: (ev, fn) => { docListeners[ev] = fn; }
};
global.addEventListener = (ev, fn) => { if (ev === 'keydown') keydown = fn; };
global.requestAnimationFrame = cb => { raf = cb; };
global.performance = { now: () => now };

// Default RNG places fruit at index 195 = cell (0,13), directly in the snake's path.
// Tests can rig upcoming values (e.g. force golden fruit) via the rigged queue.
let rigged = [];
Math.random = () => (rigged.length ? rigged.shift() : 195.5 / 295);

eval(code);

function frameAt(t) {
  now = t;
  arcs = [];
  const cb = raf;
  cb(t);
}
function snakeArcs() { return arcs.filter(a => a.style.startsWith('rgb(')); }
function head() { const s = snakeArcs(); return s[s.length - 1]; }
function key(k) { keydown({ key: k, preventDefault() {} }); }
function click(id) { listeners['click:' + id](); }
function assert(cond, msg) {
  if (!cond) { console.error('FAIL: ' + msg); process.exit(1); }
  console.log('PASS: ' + msg);
}

// 1. Tab-switch gap: a 60s frame gap must not fast-forward the game to death.
frameAt(60000);
assert(!elements.overlay.classList.contains('show'), '60s tab gap does not kill the snake (dt clamped)');

// Reset for deterministic tests.
now = 1000;
click('restartBtn');

// 2. Step left until the head is at x=1, fruit at x=0. (75ms frames; a step every 150ms)
frameAt(1075); frameAt(1150); // head 5 -> 4
frameAt(1225); frameAt(1300); // head 4 -> 3
frameAt(1375); frameAt(1450); // head 3 -> 2
frameAt(1525); frameAt(1600); // head 2 -> 1
assert(elements.score.innerHTML.includes('0'), 'no score before eating');

// 3. Eating tick: head 1 -> 0, snake grows to 6 segments, normal fruit = 10 points.
frameAt(1675); frameAt(1750);
assert(elements.score.innerHTML.includes('10'), 'score is 10 after eating normal fruit');
let segs = snakeArcs();
assert(segs.length === 6, 'snake grew to 6 segments after eating');
assert(head().x === 75, 'at tick start the head is drawn at its old cell (x=75)');

const bodyBefore = segs.slice(0, -1).map(s => ({ x: s.x, y: s.y }));

// 4. Mid-tick: the head must interpolate (no full-snake freeze on eating).
frameAt(1825); // acc = 75 of speed 147
const hx = head().x;
assert(hx > 25 && hx < 75, 'head interpolates mid-tick after eating (x=' + hx.toFixed(2) + ')');
segs = snakeArcs();
const bodyAfter = segs.slice(0, -1).map(s => ({ x: s.x, y: s.y }));
assert(JSON.stringify(bodyBefore) === JSON.stringify(bodyAfter), 'body stays static during growth tick');

// 5. Pause via the pause button: drawing must freeze exactly, no snap to grid and back.
click('pauseBtn');
assert(elements.overlay.classList.contains('show'), 'pause overlay shown');
assert(elements.overlayTitle.textContent === 'PAUSED', 'overlay shows PAUSED');
frameAt(5000); // long gap while paused
assert(head().x === hx, 'head position frozen while paused (no jump)');

// 6. Auto-pause when the tab is hidden.
click('resumeBtn');
assert(!elements.overlay.classList.contains('show'), 'overlay hidden after Resume button');
document.hidden = true;
docListeners.visibilitychange();
assert(elements.overlay.classList.contains('show'), 'auto-pause triggers on tab hide');
assert(elements.overlayTitle.textContent === 'PAUSED', 'auto-pause shows PAUSED overlay');
document.hidden = false;

// 7. Resume, then walk into the wall: head at x=0 moving left dies.
click('resumeBtn');
frameAt(5075); // acc reaches 150 >= 147 -> step into wall
assert(elements.overlayTitle.textContent === 'GAME OVER', 'game over on wall collision');
assert(elements.best.innerHTML.includes('10'), 'best score updated to 10 on game over');

// 8. Enter restarts.
key('Enter');
assert(!elements.overlay.classList.contains('show'), 'Enter restarts after game over');
assert(elements.score.innerHTML.includes('0'), 'score reset to 0');

// 9. Input buffering: a reversal is ignored, and two turns can be queued per tick.
// Head at (5,13) moving left. Right = reversal (ignored). Up then Right = two legal turns.
key('ArrowRight');
key('ArrowUp');
key('ArrowRight');
key('ArrowDown'); // queue is capped at 2, ignored
frameAt(5150); frameAt(5225); // step 1: dir = up, head (5,12)
frameAt(5300); frameAt(5375); // step 2: dir = right; head drawn at previous cell (5,12)
assert(head().x === 275 && head().y === 625,
  'queued up+right turns both execute (head at cell 5,12)');

// 10. Golden fruit: rig the next placeFruit call to spawn golden fruit at (0,13).
rigged = [195.5 / 295, 0.05]; // cell index 195, golden roll < 0.1
click('restartBtn');
frameAt(5450); frameAt(5525); // head 5 -> 4
frameAt(5600); frameAt(5675); // head 4 -> 3
frameAt(5750); frameAt(5825); // head 3 -> 2
frameAt(5900); frameAt(5975); // head 2 -> 1
frameAt(6050); frameAt(6125); // head 1 -> 0, eats golden fruit
assert(elements.score.innerHTML.includes('30'), 'golden fruit is worth 30 points');
assert(snakeArcs().length === 6, 'snake grew after eating golden fruit');

console.log('\nAll tests passed.');
