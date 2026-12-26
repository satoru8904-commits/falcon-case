const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const html = fs.readFileSync(path.join(__dirname, "..", "upgrade.html"), "utf8");

test("Upgrade animation uses the current Canvas 2D runtime", () => {
  assert.match(html, /id="upgradeWheelCanvas"/);
  assert.match(html, /function drawWheel\(/);
  assert.match(html, /function animateServerOutcome\(/);
  assert.match(html, /requestAnimationFrame/);
  assert.match(html, /fail-safe|watchdog/i);
  assert.doesNotMatch(html, /wheelRotatingGroup/);
});

test("wheel animation does not depend on SVG animationend or WAAPI", () => {
  assert.doesNotMatch(html, /rotor\.animate\(/);
  assert.doesNotMatch(html, /addEventListener\(["']animationend/);
  assert.match(html, /activeWheelRun/);
  assert.match(html, /wheelRunId/);
});
