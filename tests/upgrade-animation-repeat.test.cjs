const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const html = fs.readFileSync(path.join(__dirname, "..", "upgrade.html"), "utf8");
const start = html.indexOf("function drawWheel(");
const end = html.indexOf("function skinFallback()", start);
assert.ok(start >= 0 && end > start, "Canvas wheel renderer and animation must exist");
const source = html.slice(start, end);

test("Upgrade uses Canvas 2D and a stationary probability ring", () => {
  assert.match(html, /id="upgradeWheelCanvas"/);
  assert.match(source, /function drawWheel\(/);
  assert.match(source, /ctx\.arc\(150,150,120/);
  assert.match(source, /The pointer is stationary at 12 o’clock; only the wheel disc spins/);\n  assert.match(source, /ctx\\.rotate\\(rotation\\*Math\\.PI\\/180\\)/);
  assert.doesNotMatch(html, /id="wheelRotatingGroup"/);
  assert.doesNotMatch(source, /rotor\.animate\(/);
});

test("slow and fast modes use distinct multi-turn durations", () => {
  assert.match(source, /mode==="fast"\?3:7/);
  assert.match(source, /mode==="fast"\?2600:5600/);
  assert.match(source, /requestAnimationFrame/);
  assert.match(source, /duration\+1800/);
});
