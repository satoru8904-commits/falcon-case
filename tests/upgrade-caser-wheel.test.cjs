const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const html = fs.readFileSync(path.join(__dirname, "..", "upgrade.html"), "utf8");

test("Upgrade uses a visible roulette face with 120 rotating ticks and a fixed pointer", () => {
  assert.match(html, /id="wheelTicks"/);
  assert.match(html, /for\(let i=0;i<120;i\+\+\)/);
  assert.match(html, /class="wheel-pointer"/);
  assert.match(html, /\.chance-wheel\{width:min\(330px,78vw\)/);
});

test("slow and fast modes have distinct, visible spin durations", () => {
  assert.match(html, /const turns=reducedMotion\?1:\(mode==="fast"\?3:8\)/);
  assert.match(html, /const duration=reducedMotion\?850:\(mode==="fast"\?2700:6500\)/);
});
