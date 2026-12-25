const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const source = fs.readFileSync(path.join(__dirname, "..", "upgrade.html"), "utf8");

test("superseded animation clears its own timer and listener before stale-token exit", () => {
  const start = source.indexOf("function animateServerOutcome(");
  const end = source.indexOf("\nfunction skinFallback", start);
  assert.ok(start >= 0 && end > start, "animation function exists");
  const fn = source.slice(start, end);
  const finishStart = fn.indexOf("const finish=()=>{");
  const finishEnd = fn.indexOf("\n  };", finishStart);
  const finish = fn.slice(finishStart, finishEnd);
  const clearTimer = finish.indexOf("clearTimeout(failSafe)");
  const removeListener = finish.indexOf('removeEventListener("animationend",onEnd)');
  const staleExit = finish.indexOf("if(token!==wheelAnimationToken){resolve();return;}");
  assert.ok(clearTimer >= 0 && removeListener >= 0 && staleExit >= 0);
  assert.ok(clearTimer < staleExit && removeListener < staleExit,
    "cleanup must run before a superseded token exits");
});

test("completion is idempotent and preserves the current wheel on stale callbacks", () => {
  const start = source.indexOf("function animateServerOutcome(");
  const end = source.indexOf("\nfunction skinFallback", start);
  const fn = source.slice(start, end);
  assert.match(fn, /if\(settled\)return;[\s\S]*?settled=true;/);
  assert.match(fn, /if\(token!==wheelAnimationToken\)\{resolve\(\);return;\}[\s\S]*?wheelRotation=/);
  assert.match(fn, /rotor\.classList\.remove\("is-spinning"\)/);
  assert.match(fn, /rotor\.classList\.add\("is-spinning"\)/);
});
