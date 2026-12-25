const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const source = fs.readFileSync(require("node:path").join(__dirname, "..", "upgrade.html"), "utf8");

test("upgrade animation always cleans up a superseded run before checking its token", () => {
  const start = source.indexOf("function animateServerOutcome(");
  const end = source.indexOf("\nfunction skinFallback", start);
  assert.ok(start >= 0 && end > start, "animation function is present");
  const fn = source.slice(start, end);
  const cleanup = fn.match(/const cleanup=\(\)=>\{([\s\S]*?)\n  \};/);
  const finish = fn.match(/const finish=\(\)=>\{([\s\S]*?)\n  \};/);
  assert.ok(cleanup, "cleanup function is present");
  assert.ok(finish, "finish function is present");
  assert.match(cleanup[1], /clearTimeout\(failSafe\)/);
  assert.match(cleanup[1], /removeEventListener\("animationend",onEnd\)/);
  assert.ok(finish[1].indexOf("settled=true;cleanup();") < finish[1].indexOf("token!==wheelAnimationToken"),
    "cleanup must happen before stale-token exit");
  assert.match(finish[1], /if\(token!==wheelAnimationToken\)\{resolve\(\);return;\}/);
});

test("animation completion is idempotent and event listener is named/reusable", () => {
  const start = source.indexOf("function animateServerOutcome(");
  const end = source.indexOf("\nfunction skinFallback", start);
  const fn = source.slice(start, end);
  assert.match(fn, /if\(settled\)return;[\s\S]*?settled=true;cleanup\(\);/);
  assert.match(fn, /function onEnd\(event\)/);
  assert.match(fn, /rotor\.addEventListener\("animationend",onEnd\)/);
  assert.match(fn, /failSafe=setTimeout\(finish,duration\+350\)/);
  assert.match(fn, /rotor\.classList\.remove\("is-spinning"\)/);
  assert.match(fn, /rotor\.classList\.add\("is-spinning"\)/);
});
