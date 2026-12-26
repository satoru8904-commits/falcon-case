const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const html = fs.readFileSync(path.join(__dirname, "..", "upgrade.html"), "utf8");

test("Upgrade offers supported multiplier presets and manual target selection", () => {
  for (const value of ["1.2", "1.8", "2", "3", "5", "10"]) assert.ok(html.includes('data-multiplier="' + value + '"'));
  assert.ok(html.includes('id="targetMultiplier"'));
  assert.ok(html.includes("function chooseTargetByMultiplier"));
});

test("Upgrade remains manual-only with no auto mode controls", () => {
  for (const id of ["autoMode", "autoBudget", "autoPlays", "stopAuto"]) assert.ok(!html.includes('id="' + id + '"'));
  assert.ok(!html.includes("autoStopRequested"));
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
