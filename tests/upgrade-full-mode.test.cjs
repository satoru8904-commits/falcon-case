const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const html = fs.readFileSync(path.join(__dirname, "..", "upgrade.html"), "utf8");

test("Upgrade offers multiplier presets and manual target selection", () => {
  for (const value of ["1.5", "2", "5", "10"]) assert.ok(html.includes('data-multiplier="' + value + '"'));
  assert.ok(html.includes('id="targetMultiplier"'));
  assert.ok(html.includes("function chooseTargetByMultiplier"));
});

test("Auto Upgrade is explicit, capped, balance-only and has a stop control", () => {
  assert.ok(html.includes('id="autoMode"'));
  assert.ok(html.includes('id="autoBudget"'));
  assert.ok(html.includes('id="autoPlays"'));
  assert.ok(html.includes('id="stopAuto"'));
  assert.ok(html.includes('if(source())'));
  assert.ok(html.includes('budget>catalog.balance_kopecks'));
  assert.ok(html.includes('Math.min(20'));
  assert.ok(html.includes('window.confirm('));
  assert.ok(html.includes('autoStopRequested'));
});

test("Every auto attempt still uses the existing server-authoritative endpoint", () => {
  assert.ok(html.includes('fetch("/api/upgrade?action=attempt"'));
  assert.ok(html.includes('animateServerOutcome(u.result,u.chance,u.roll_number,spinMode,data.wheel)'));
  assert.ok(html.includes('requestId:crypto.randomUUID()'));
});

test("Public explanatory note does not disclose the house-edge percentage", () => {
  assert.ok(!html.includes("90% ×"));
  assert.ok(!html.includes("90% /"));
});
