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

class FakeAnimation {
  constructor(keyframes, options) {
    this.keyframes = keyframes;
    this.options = options;
    this.onfinish = null;
    this.oncancel = null;
    this.cancelled = false;
  }
  finish() {
    const callback = this.onfinish;
    if (callback) callback();
  }
  cancel() {
    this.cancelled = true;
    const callback = this.oncancel;
    if (callback) callback();
  }
}

class FakeElement {
  constructor() {
    this.textContent = "";
    this.animations = [];
    this.style = {
      transform: "",
      transformBox: "",
      transformOrigin: "",
      setProperty() {},
      removeProperty() {}
    };
    this.classList = { remove() {} };
  }
  getBoundingClientRect() { return { width: 250, height: 250 }; }
  animate(keyframes, options) {
    const animation = new FakeAnimation(keyframes, options);
    this.animations.push(animation);
    return animation;
  }
}

function makeHarness() {
  const rotor = new FakeElement();
  const elements = {
    wheelRotatingGroup: rotor,
    chanceWheel: new FakeElement(),
    wheelPercent: new FakeElement(),
    wheelCaption: new FakeElement()
  };
  let timerId = 0;
  const timers = new Map();
  const context = {
    $: id => elements[id],
    paintWheel() {},
    window: { matchMedia: () => ({ matches: false }) },
    performance: { now: () => 0 },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    setTimeout: (callback, delay) => {
      const id = ++timerId;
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
  return { api, rotor, elements, timers };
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

test("ten consecutive spins each create a fresh animation and stop at the server angle", async () => {
  const h = makeHarness();
  for (let i = 0; i < 10; i++) {
    const roll = i % 2 ? 8123 : 2345;
    const wheel = wheelFor(roll);
    const result = i % 2 ? "failed" : "success";
    const promise = h.api.animateServerOutcome(result, 45.68, roll, i % 2 ? "fast" : "slow", wheel);
    const animation = h.rotor.animations.at(-1);
    assert.ok(animation, "animation object was created");
    assert.equal(animation.options.fill, "both");
    animation.finish();
    await promise;
    assert.ok(Math.abs(h.api.rotation() - finalRotation(roll, wheel)) < 0.000001);
    assert.equal(h.api.active(), null);
    assert.equal(h.elements.wheelCaption.textContent, result === "success" ? "WIN · СЕРВЕР" : "LOSE · СЕРВЕР");
  }
  assert.equal(h.rotor.animations.length, 10);
  assert.equal(new Set(h.rotor.animations).size, 10, "every attempt owns a distinct animation object");
  assert.equal(h.timers.size, 0, "all fail-safe timers were cleared");
});

test("a superseded animation cleans itself and cannot overwrite the newer result", async () => {
  const h = makeHarness();
  const firstWheel = wheelFor(2000);
  const firstPromise = h.api.animateServerOutcome("success", 45.68, 2000, "slow", firstWheel);
  const firstAnimation = h.rotor.animations.at(-1);

  const secondWheel = wheelFor(9000);
  const secondPromise = h.api.animateServerOutcome("failed", 45.68, 9000, "fast", secondWheel);
  const secondAnimation = h.rotor.animations.at(-1);

  assert.notEqual(firstAnimation, secondAnimation);
  assert.equal(firstAnimation.cancelled, true);
  await firstPromise;
  secondAnimation.finish();
  await secondPromise;

  assert.equal(h.elements.wheelCaption.textContent, "LOSE · СЕРВЕР");
  assert.ok(Math.abs(h.api.rotation() - finalRotation(9000, secondWheel)) < 0.000001);
  assert.equal(h.api.active(), null);
  assert.equal(h.timers.size, 0);
});

test("the fail-safe timer completes the wheel if the animation finish event is missing", async () => {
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

test("the animation no longer depends on CSS animationend or class restart", () => {
  assert.match(animationSource, /rotor\.animate\(/);
  assert.match(animationSource, /requestAnimationFrame\(step\)/);
  assert.doesNotMatch(animationSource, /addEventListener\(["\x27]animationend/);
  assert.doesNotMatch(html, /falcon-wheel-spin/);
});
