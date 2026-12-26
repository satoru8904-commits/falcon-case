const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const html = fs.readFileSync(path.join(__dirname, "..", "upgrade.html"), "utf8");
const start = html.indexOf("function animateServerOutcome(");
const end = html.indexOf("function skinFallback()", start);
assert.ok(start >= 0 && end > start, "Upgrade wheel function must exist");
const animationSource = html.slice(start, end);

function createHarness() {
  let now = 100;
  let nextId = 1;
  const frames = new Map();
  const timers = new Map();
  const rotor = {
    style: {},
    getBoundingClientRect() { return { width: 300, height: 300 }; }
  };
  const nodes = {
    wheelRotatingGroup: rotor,
    wheelPercent: { textContent: "" },
    wheelCaption: { textContent: "" }
  };
  const context = {
    console,
    Math,
    Number,
    Promise,
    window: { matchMedia: () => ({ matches: false }) },
    $: id => nodes[id],
    paintWheel: () => {},
    wheelRotation: 0,
    activeWheelAnimation: null,
    wheelAnimationToken: 0,
    requestAnimationFrame: callback => {
      const id = nextId++;
      frames.set(id, callback);
      return id;
    },
    cancelAnimationFrame: id => frames.delete(id),
    setTimeout: callback => {
      const id = nextId++;
      timers.set(id, callback);
      return id;
    },
    clearTimeout: id => timers.delete(id)
  };
  vm.createContext(context);
  vm.runInContext(animationSource + "; this.animateServerOutcome = animateServerOutcome;", context);
  return {
    context,
    rotor,
    nodes,
    tick(time) {
      now = time;
      const pending = [...frames.values()];
      frames.clear();
      for (const callback of pending) callback(now);
    }
  };
}

function wheelFor(chance, roll) {
  const winningRolls = Math.round(chance * 100);
  const winSpan = winningRolls * 360 / 10000;
  const winStart = 270 - winSpan / 2;
  return {
    winning_rolls: winningRolls,
    win_start_deg: winStart,
    win_span_deg: winSpan,
    roll_angle_deg: winStart + (roll - 0.5) * 360 / 10000
  };
}

test("Upgrade wheel validates that the server result matches the exact roll", async () => {
  const h = createHarness();
  const chance = 25;
  await assert.rejects(
    h.context.animateServerOutcome("success", chance, 2501, "slow", wheelFor(chance, 2501)),
    /несогласованный результат/
  );
});

test("Upgrade wheel completes consecutive server rolls at their exact stop angles", async () => {
  const h = createHarness();
  const first = h.context.animateServerOutcome("success", 25, 2500, "fast", wheelFor(25, 2500));
  h.tick(100);
  h.tick(2900);
  await first;
  const firstAngle = Number(h.rotor.style.transform.match(/rotate\(([-\d.]+)deg\)/)[1]);
  const expectedFirst = (360 - wheelFor(25, 2500).roll_angle_deg + 360) % 360;
  assert.ok(Math.abs(firstAngle - expectedFirst) < 0.0001);

  const second = h.context.animateServerOutcome("failed", 25, 7500, "slow", wheelFor(25, 7500));
  h.tick(3000);
  h.tick(9600);
  await second;
  const secondAngle = Number(h.rotor.style.transform.match(/rotate\(([-\d.]+)deg\)/)[1]);
  const expectedSecond = (360 - wheelFor(25, 7500).roll_angle_deg + 360) % 360;
  assert.ok(Math.abs(secondAngle - expectedSecond) < 0.0001);
  assert.equal(h.nodes.wheelCaption.textContent, "LOSE · СЕРВЕР");
});

test("Upgrade wheel uses requestAnimationFrame, not browser-specific SVG WAAPI", () => {
  assert.match(animationSource, /requestAnimationFrame\(step\)/);
  assert.doesNotMatch(animationSource, /rotor\.animate\(/);
  assert.match(animationSource, /failSafe=setTimeout\(\(\)=>finish\(true\)/);
});
