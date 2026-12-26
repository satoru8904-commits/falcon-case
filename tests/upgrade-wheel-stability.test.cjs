const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const html = fs.readFileSync(path.join(__dirname, "..", "upgrade.html"), "utf8");
const start = html.indexOf("function animateServerOutcome(");
const end = html.indexOf("\nwindow.addEventListener(\"resize\"", start);
assert.ok(start >= 0 && end > start, "Upgrade wheel animation function must exist");
const animationSource = html.slice(start, end);

function wheelFor(chance, roll) {
  const winning = Math.round(chance * 100);
  const span = winning * 360 / 10000;
  const start = 270 - span / 2;
  return { winning_rolls: winning, win_start_deg: start, win_span_deg: span,
    roll_angle_deg: start + (roll - 0.5) * 360 / 10000 };
}

function harness() {
  let next = 1;
  const frames = new Map(), timers = new Map(), draws = [];
  const nodes = { wheelPercent: { textContent: "" }, wheelCaption: { textContent: "" } };
  const context = {
    Math, Number, Promise, console,
    wheelCanvas: {}, wheelCtx: {}, markerAngle: 0, wheelRunId: 0, activeWheelRun: null,
    window: { matchMedia: () => ({ matches: false }), requestAnimationFrame: fn => {
      const id = next++; frames.set(id, fn); return id;
    }, cancelAnimationFrame: id => frames.delete(id) },
    setTimeout: fn => { const id = next++; timers.set(id, fn); return id; },
    clearTimeout: id => timers.delete(id),
    $: id => nodes[id],
    drawWheel: (_chance, _geometry, angle) => draws.push(angle),
    formatRoll: roll => String(roll)
  };
  vm.createContext(context);
  vm.runInContext(animationSource + "\nthis.spin = animateServerOutcome;", context);
  return {
    context, nodes, draws, frames, timers,
    tick(time) {
      const pending = [...frames.entries()]; frames.clear();
      for (const [, fn] of pending) fn(time);
    },
    fireTimer() {
      const pending = [...timers.values()]; timers.clear();
      for (const fn of pending) fn();
    }
  };
}

test("wheel completes ten consecutive server-directed spins without reload", async () => {
  const h = harness();
  const rolls = [1200, 8200, 2400, 7600, 3100, 9100, 1800, 6900, 4500, 9900];
  for (let i = 0; i < rolls.length; i++) {
    const roll = rolls[i], chance = 25, result = roll <= 2500 ? "success" : "failed";
    const geometry = wheelFor(chance, roll);
    const promise = h.context.spin(result, chance, roll, i % 2 ? "slow" : "fast", geometry);
    h.tick(i * 10000);
    h.tick(i * 10000 + (i % 2 ? 5601 : 2601));
    await promise;
    const expected = ((geometry.roll_angle_deg % 360) + 360) % 360;
    assert.ok(Math.abs(h.context.markerAngle - expected) < 1e-8, `spin ${i + 1} stops at server angle`);
    assert.equal(h.nodes.wheelCaption.textContent, result === "success" ? `WIN · ${roll}` : `LOSE · ${roll}`);
    assert.equal(h.frames.size, 0);
    assert.equal(h.timers.size, 0);
  }
});

test("cancelled stale frame cannot overwrite the next spin", async () => {
  const h = harness();
  const a = wheelFor(25, 1200), b = wheelFor(25, 8200);
  const first = h.context.spin("success", 25, 1200, "fast", a);
  const stale = [...h.frames.values()][0];
  const second = h.context.spin("failed", 25, 8200, "fast", b);
  const drawCount = h.draws.length;
  stale(999999);
  assert.equal(h.draws.length, drawCount);
  h.tick(100); h.tick(2701);
  await Promise.all([first, second]);
  assert.equal(h.context.markerAngle, ((b.roll_angle_deg % 360) + 360) % 360);
  assert.equal(h.nodes.wheelCaption.textContent, "LOSE · 8200");
  assert.equal(h.frames.size, 0);
  assert.equal(h.timers.size, 0);
});

test("watchdog commits exact server angle and cleans pending RAF", async () => {
  const h = harness(), geometry = wheelFor(10, 9000);
  const promise = h.context.spin("failed", 10, 9000, "slow", geometry);
  h.fireTimer();
  await promise;
  assert.equal(h.context.markerAngle, ((geometry.roll_angle_deg % 360) + 360) % 360);
  assert.equal(h.nodes.wheelCaption.textContent, "LOSE · 9000");
  assert.equal(h.frames.size, 0);
  assert.equal(h.timers.size, 0);
});

test("server result remains authoritative; client does not recalculate WIN/LOSE", async () => {
  const h = harness(), geometry = wheelFor(25, 7500);
  const promise = h.context.spin("success", 25, 7500, "fast", geometry);
  h.tick(100); h.tick(2701);
  await promise;
  assert.equal(h.nodes.wheelCaption.textContent, "WIN · 7500");
  assert.equal(h.context.markerAngle, ((geometry.roll_angle_deg % 360) + 360) % 360);
});

test("invalid server geometry is rejected before animation", async () => {
  const h = harness(), geometry = wheelFor(25, 7500);
  geometry.win_span_deg = 0;
  await assert.rejects(h.context.spin("failed", 25, 7500, "fast", geometry), /Некорректная геометрия/);
  assert.equal(h.frames.size, 0);
  assert.equal(h.timers.size, 0);
});
