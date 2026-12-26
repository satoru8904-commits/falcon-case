const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const html = fs.readFileSync(path.join(__dirname, "..", "upgrade.html"), "utf8");
const start = html.indexOf("const WHEEL_TICK_SPACE=1000000;");
const end = html.indexOf("function skinFallback()", start);
assert.ok(start >= 0 && end > start, "CaseForge-style Upgrade gauge must exist");
const animationSource = html.slice(start, end);

function makeHarness() {
  let now = 100, nextId = 1;
  const frames = new Map(), timers = new Map();
  const needle = {
    style: {},
    getBoundingClientRect() { return { width: 300, height: 300 }; }
  };
  const green = { attributes: {}, setAttribute(k, v) { this.attributes[k] = v; } };
  const nodes = {
    gaugeNeedle: needle,
    wheelGreen: green,
    wheelPercent: { textContent: "" },
    wheelCaption: { textContent: "" }
  };
  const context = {
    console, Math, Number, Promise, Error,
    window: { matchMedia: () => ({ matches: false }) },
    $: id => nodes[id],
    requestAnimationFrame: callback => { const id=nextId++; frames.set(id, callback); return id; },
    cancelAnimationFrame: id => frames.delete(id),
    setTimeout: (callback, delay) => { const id=nextId++; timers.set(id,{callback,delay}); return id; },
    clearTimeout: id => timers.delete(id)
  };
  vm.createContext(context);
  vm.runInContext(animationSource + "; this.animateServerOutcome=animateServerOutcome; this.rotation=()=>wheelRotation;", context);
  return {
    context, needle, nodes, frames, timers,
    tick(time) { now=time; const pending=[...frames.values()]; frames.clear(); for(const cb of pending)cb(now); }
  };
}

function wheelFor(chance, roll) {
  const threshold = Math.floor(chance * 10000);
  return {
    winning_rolls: threshold,
    win_start_deg: 0,
    win_span_deg: threshold * 360 / 1000000,
    roll_angle_deg: roll * 360 / 1000000
  };
}

test("Upgrade rejects a server result that disagrees with its one-million-ticket roll", async () => {
  const h=makeHarness(), chance=45.68, roll=456800;
  await assert.rejects(
    h.context.animateServerOutcome("success",chance,roll,"slow",wheelFor(chance,roll)),
    /несогласованный результат/
  );
});

test("CaseForge-style gauge stops exactly on consecutive server rolls", async () => {
  const h=makeHarness(), chance=45.68;
  for (const [roll,result] of [[456799,"success"],[456800,"failed"],[999999,"failed"],[0,"success"]]) {
    const promise=h.context.animateServerOutcome(result,chance,roll,"slow",wheelFor(chance,roll));
    h.tick(100); h.tick(4000); await promise;
    const angle=Number(h.needle.style.transform.match(/rotate\(([-\d.]+)deg\)/)[1]);
    const expected=(roll/1000000*360)%360;
    assert.ok(Math.abs(((angle-expected+540)%360)-180)<0.0001);
    assert.equal(h.nodes.wheelCaption.textContent,result==="success"?"WIN · СЕРВЕР":"LOSE · СЕРВЕР");
  }
  assert.equal(h.frames.size,0);
  assert.equal(h.timers.size,0);
});

test("winning arc is calculated from the same ticket threshold", () => {
  const h=makeHarness(), chance=45.68;
  const promise=h.context.animateServerOutcome("success",chance,1,"slow",wheelFor(chance,1));
  h.tick(100); h.tick(4000);
  return promise.then(()=>{
    const values=h.nodes.wheelGreen.attributes["stroke-dasharray"].split(" ").map(Number);
    assert.ok(Math.abs(values[0]-(chance/100*2*Math.PI*120))<0.0001);
  });
});

test("gauge uses deterministic requestAnimationFrame and a one-million ticket space", () => {
  assert.match(animationSource,/requestAnimationFrame\(step\)/);
  assert.match(animationSource,/WHEEL_TICK_SPACE=1000000/);
  assert.doesNotMatch(animationSource,/\.animate\(/);
});
