const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const html = fs.readFileSync(path.join(__dirname, "..", "upgrade.html"), "utf8");
const start = html.indexOf("function wheelGeometry(");
const end = html.indexOf("function skinFallback()", start);
assert.ok(start >= 0 && end > start, "Canvas wheel renderer and animation must exist");
const wheelSource = html.slice(start, end);

function wheelFor(chance, roll) {
  const winningRolls = Math.round(chance * 100);
  const span = winningRolls * 360 / 10000;
  const start = 270 - span / 2;
  return {
    winning_rolls: winningRolls,
    win_start_deg: start,
    win_span_deg: span,
    roll_angle_deg: start + (roll - 0.5) * 360 / 10000
  };
}

function normalize(angle) {
  return ((angle % 360) + 360) % 360;
}

function formatRoll(value) { const n = String(Math.max(0, Math.min(10000, Math.trunc(Number(value) || 0)))).padStart(4, "0"); return n.slice(0, -3) + " " + n.slice(-3); }

function createHarness() {
  let nextId = 1;
  const frames = new Map();
  const timers = new Map();
  const noop = () => {};
  const ctx = new Proxy({}, { get: (target, key) => target[key] || noop, set: (target, key, value) => (target[key] = value, true) });
  const canvas = {
    width: 0,
    height: 0,
    getBoundingClientRect: () => ({ width: 300, height: 300 }),
    getContext: () => ctx
  };
  const nodes = {
    upgradeWheelCanvas: canvas,
    wheelPercent: { textContent: "" },
    wheelCaption: { textContent: "" }
  };
  const window = {
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: false }),
    addEventListener: noop,
    requestAnimationFrame(callback) {
      const id = nextId++;
      frames.set(id, callback);
      return id;
    },
    cancelAnimationFrame(id) { frames.delete(id); }
  };
  const context = {
    window, console, Math, Number, String, Promise, Error,
    $: id => nodes[id],
    setTimeout(callback, delay) {
      const id = nextId++;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimeout(id) { timers.delete(id); }
  };
  vm.createContext(context);
  vm.runInContext(
    wheelSource + "; this.spin = animateServerOutcome; this.angle = () => wheelRotation; this.active = () => activeWheelRun; this.geometry = wheelGeometry;",
    context
  );
  return {
    context, nodes, frames, timers,
    tick(time) {
      const pending = [...frames.entries()];
      frames.clear();
      for (const [, callback] of pending) callback(time);
    },
    fireWatchdog() {
      const entry = [...timers.entries()][0];
      assert.ok(entry, "watchdog timer should be scheduled");
      entry[1].callback();
    }
  };
}

test("Canvas sector uses exact server-provided start and span", () => {
  const h = createHarness();
  const serverWheel = { winning_rolls: 2500, win_start_deg: 201.125, win_span_deg: 89.75, roll_angle_deg: 246.5 };
  const geometry = h.context.geometry(25, serverWheel);
  assert.equal(geometry.wins, 2500);
  assert.equal(geometry.span, 89.75);
  assert.equal(geometry.start, 201.125);
});

test("ten consecutive spins stop at each exact server-provided roll angle", async () => {
  const h = createHarness();
  const rolls = [1200, 8200, 2400, 7600, 3100, 9100, 1800, 6900, 4500, 9900];
  let time = 100;
  for (let i = 0; i < rolls.length; i++) {
    const roll = rolls[i];
    const chance = 25;
    const wheel = wheelFor(chance, roll);
    const result = roll <= wheel.winning_rolls ? "success" : "failed";
    const mode = i % 2 ? "slow" : "fast";
    const duration = mode === "slow" ? 5600 : 2600;
    const pending = h.context.spin(result, chance, roll, mode, wheel);
    h.tick(time);
    h.tick(time + duration + 1);
    await pending;
    assert.ok(Math.abs(h.context.angle() - normalize(270 - wheel.roll_angle_deg)) < 1e-8, "spin " + (i + 1) + " must end on the server roll");
    assert.equal(h.context.active(), null);
    assert.equal(h.nodes.wheelCaption.textContent, (result === "success" ? "WIN · " : "LOSE · ") + formatRoll(roll));
    assert.equal(h.frames.size, 0);
    assert.equal(h.timers.size, 0);
    time += duration + 100;
  }
});

test("server outcome remains authoritative even if local roll math would disagree", async () => {
  const h = createHarness();
  const chance = 25, roll = 7500, wheel = wheelFor(chance, roll);
  const pending = h.context.spin("success", chance, roll, "fast", wheel);
  h.tick(100);
  h.tick(2701);
  await pending;
  assert.equal(h.nodes.wheelCaption.textContent, "WIN · 7 500");
  assert.ok(Math.abs(h.context.angle() - normalize(270 - wheel.roll_angle_deg)) < 1e-8);
});

test("a cancelled stale frame cannot overwrite the next server result", async () => {
  const h = createHarness();
  const firstWheel = wheelFor(25, 2000);
  const first = h.context.spin("success", 25, 2000, "slow", firstWheel);
  h.tick(100);
  h.tick(1100);
  const secondWheel = wheelFor(25, 9000);
  const second = h.context.spin("failed", 25, 9000, "fast", secondWheel);
  await first;
  h.tick(2000);
  h.tick(4601);
  await second;
  assert.equal(h.nodes.wheelCaption.textContent, "LOSE · 9 000");
  assert.ok(Math.abs(h.context.angle() - normalize(270 - secondWheel.roll_angle_deg)) < 1e-8);
  assert.equal(h.context.active(), null);
  assert.equal(h.frames.size, 0);
  assert.equal(h.timers.size, 0);
});

test("watchdog commits the exact server angle when animation frames are throttled", async () => {
  const h = createHarness();
  const wheel = wheelFor(45.68, 4567);
  const pending = h.context.spin("success", 45.68, 4567, "slow", wheel);
  const watchdog = [...h.timers.values()][0];
  assert.ok(watchdog && watchdog.delay >= 7000);
  h.fireWatchdog();
  await pending;
  assert.ok(Math.abs(h.context.angle() - normalize(270 - wheel.roll_angle_deg)) < 1e-8);
  assert.equal(h.context.active(), null);
  assert.equal(h.frames.size, 0);
  assert.equal(h.timers.size, 0);
});
