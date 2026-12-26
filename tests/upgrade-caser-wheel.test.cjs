const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const html=fs.readFileSync(path.join(__dirname,"..","upgrade.html"),"utf8");

test("Upgrade uses the CaseForge-style gauge with a fixed green ticket arc and moving needle",()=>{
  assert.match(html,/id="wheelGreen"/);
  assert.match(html,/id="gaugeNeedle"/);
  assert.match(html,/stroke-dasharray/);
  assert.match(html,/const WHEEL_TICK_SPACE=1000000/);
});

test("needle spin follows one exact server roll with four turns and a stable duration",()=>{
  assert.match(html,/const WHEEL_FULL_TURNS=4/);
  assert.match(html,/const WHEEL_SPIN_MS=3600/);
  assert.match(html,/const destination=\(\(roll\/WHEEL_TICK_SPACE\)\*360\)%360/);
  assert.match(html,/const expectedResult=roll<winningRolls/);
  assert.doesNotMatch(html,/id="wheelTicks"/);
});
