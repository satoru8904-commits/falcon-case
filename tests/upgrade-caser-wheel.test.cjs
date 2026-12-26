const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const html = fs.readFileSync(path.join(__dirname, "..", "upgrade.html"), "utf8");

test("Upgrade renders stationary roulette sectors and a Canvas pointer", () => {
  assert.match(html, /id="upgradeWheelCanvas"/);
  assert.match(html, /function drawWheel\(/);
  assert.match(html, /for\(let i=0;i<200;i\+\+\)/);
  assert.match(html, /Only the pointer moves/);
  assert.match(html, /const a=angle\*Math\.PI\/180/);
  assert.match(html, /\.chance-wheel\{width:min\(330px,78vw\)/);
});

test("slow and fast modes have distinct deterministic spin durations", () => {
  assert.match(html, /const turns=reduced\?1:\(mode==="fast"\?3:7\),duration=reduced\?900:\(mode==="fast"\?2600:5600\)/);
});
