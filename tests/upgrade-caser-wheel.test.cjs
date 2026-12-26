const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const html = fs.readFileSync(path.join(__dirname, "..", "upgrade.html"), "utf8");

test("Upgrade exposes a responsive Canvas wheel", () => {
  assert.match(html, /id="upgradeWheelCanvas"/);
  assert.match(html, /\.chance-wheel\{width:min\(330px,78vw\)/);
  assert.match(html, /getContext\("2d"\)/);
  assert.match(html, /function drawWheel\(/);
});

test("wheel stop is derived from the server-provided roll angle", () => {
  assert.match(html, /const wins=Number\(serverWheel\.winning_rolls\)/);
  assert.match(html, /target=Number\(serverWheel\.roll_angle_deg\)/);
  assert.match(html, /targetRotation=normalize\(270-target\)/);
  assert.match(html, /wheelRotation=targetRotation/);
  assert.match(html, /result==="success"\?"WIN · "/);
  assert.doesNotMatch(html, /result!==\(roll<=wins\?"success":"failed"\)/);
});
