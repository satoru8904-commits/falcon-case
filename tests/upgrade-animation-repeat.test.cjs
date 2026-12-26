const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const html = fs.readFileSync(path.join(__dirname, "..", "upgrade.html"), "utf8");
const start = html.indexOf("let wheelRotation=0,activeWheelAnimation=null,wheelAnimationToken=0;");
const end = html.indexOf("\nfunction skinFallback", start);
assert.ok(start >= 0 && end > start, "Upgrade animation function exists");
const animationSource = html.slice(start, end);

class FakeElement {
  constructor() {
    this.textContent = "";
    this.style = { transform: "", transformBox: "", transformOrigin: "" };
  }
  getBoundingClientRect() { return { width: 250, height: 250 }; }
}

function makeHarness() {
  const rotor = new FakeElement();
  const elements = {
    wheelRotatingGroup: rotor,
    chanceWheel: new FakeElement(),
    wheelPercent: new FakeElement(),
    wheelCaption: new FakeElement()
  };
  let nextId = 0;
  let now = 100;
  const frames = new Map();
  const timers = new Map();
  const context = {
    $: id => elements[id],
    paintWheel() {},
    window: { matchMedia: () => ({ matches: false }) },
    requestAnimationFrame: callback => {
      const id = ++nextId;
      frames.set(id, callback);
      return id;
    },
    cancelAnimationFrame: id => frames.delete(id),
    setTimeout: (callback, delay) => {
      const id = ++nextId;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimeout: id => timers.delete(id),
    console,
    Number, Math, Promise, Error
  };
  const api = vm.runInNewContext(
    animationSource + "\n;({ animateServerOutcome, rotation: () => wheelRotation, active: () => activeWheelAnimation })",
    context
  );
  return {
    api, rotor, elements, timers, frames,
    tick(time) {
      now = time;
      const pending = [...frames.values()];
      frames.clear();
      for (const callback of pending) callback(now);
    }
  };
}

function wheelFor(roll, winningRolls = 4568, winStart = 187.776) {
  return {
    winning_rolls: winningRolls,
    win_start_deg: winStart,
    win_span_deg: winningRolls * 360 / 10000,
    roll_angle_deg: winStart + (roll - 0.5) * 360 / 10000
  };
}

function finalRotation(roll, wheel) {
  const angle = ((wheel.roll_angle_deg % 360) + 360) % 360;
  return ((360 - angle) % 360 + 360) % 360;
}

async function finishSpin(h, promise, time, duration) {
  h.tick(time);
  h.tick(time + duration + 20);
  await promise;
}

test("ten consecutive spins stop at each exact server-provided angle", async () => {
  const h = makeHarness();
  let time = 100;
  for (let i = 0; i < 10; i++) {
    const roll = i % 2 ? 8123 : 2345;
    const wheel = wheelFor(roll);
    const result = i % 2 ? "failed" : "success";
    const mode = i % 2 ? "fast" : "slow";
    const duration = mode === "fast" ? 2700 : 6500;
    const promise = h.api.animateServerOutcome(result, 45.68, roll, mode, wheel);
    await finishSpin(h, promise, time, duration);
    time += duration + 100;
    assert.ok(Math.abs(h.api.rotation() - finalRotation(roll, wheel)) < 0.000001);
    assert.equal(h.api.active(), null);
    assert.equal(h.elements.wheelCaption.textContent, result === "success" ? "WIN · СЕРВЕР" : "LOSE · СЕРВЕР");
  }
  assert.equal(h.timers.size, 0, "all fail-safe timers were cleared");
  assert.equal(h.frames.size, 0, "no animation frames were left running");
});

test("a superseded animation cleans itself and cannot overwrite the newer result", async () => {
  const h = makeHarness();
  const firstWheel = wheelFor(2000);
  const firstPromise = h.api.animateServerOutcome("success", 45.68, 2000, "slow", firstWheel);
  const firstFrameCount = h.frames.size;

  const secondWheel = wheelFor(9000);
  const secondPromise = h.api.animateServerOutcome("failed", 45.68, 9000, "fast", secondWheel);
  assert.ok(firstFrameCount > 0);
  await firstPromise;
  h.tick(100);
  h.tick(3000);
  await secondPromise;

  assert.equal(h.elements.wheelCaption.textContent, "LOSE · СЕРВЕР");
  assert.ok(Math.abs(h.api.rotation() - finalRotation(9000, secondWheel)) < 0.000001);
  assert.equal(h.api.active(), null);
  assert.equal(h.timers.size, 0);
  assert.equal(h.frames.size, 0);
});

test("the fail-safe timer completes the wheel if requestAnimationFrame is throttled", async () => {
  const h = makeHarness();
  const wheel = wheelFor(4567);
  const promise = h.api.animateServerOutcome("success", 45.68, 4567, "slow", wheel);
  const timer = [...h.timers.values()][0];
  assert.ok(timer && timer.delay > 5200);
  timer.callback();
  await promise;
  assert.ok(Math.abs(h.api.rotation() - finalRotation(4567, wheel)) < 0.000001);
  assert.equal(h.api.active(), null);
  assert.equal(h.timers.size, 0);
});

test("the wheel uses deterministic RAF and does not depend on WAAPI or animationend", () => {
  assert.match(animationSource, /requestAnimationFrame\(step\)/);
  assert.doesNotMatch(animationSource, /rotor\.animate\(/);
  assert.doesNotMatch(animationSource, /addEventListener\(["\x27]animationend/);
  assert.match(animationSource, /expectedResult=roll<=winningRolls\?"success":"failed"/);
});
