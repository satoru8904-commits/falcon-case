const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const html=fs.readFileSync(path.join(__dirname,"..","upgrade.html"),"utf8");
const api=fs.readFileSync(path.join(__dirname,"..","api","upgrade.js"),"utf8");
const migration=fs.readFileSync(path.join(__dirname,"..","supabase","migrations","20261226070000_caseforge_upgrade_core.sql"),"utf8");

test("Upgrade UI uses the CaseForge-style needle gauge with server roll only",()=>{
  assert.ok(html.includes('id="gaugeNeedle"'));
  assert.ok(html.includes("const WHEEL_TICK_SPACE=1000000;"));
  assert.ok(html.includes("const destination=((roll/WHEEL_TICK_SPACE)*360)%360;"));
  assert.ok(html.includes("const expectedResult=roll<=winningRolls?\"success\":\"failed\""));
});

test("Upgrade API calls the new fairness RPC and builds wheel from its threshold",()=>{
  assert.ok(api.includes('rpc/falcon_upgrade_attempt_caseforge'));
  assert.ok(api.includes("Number(upgrade.win_threshold)"));
  assert.ok(api.includes("roll*360/1000000"));
});

test("SQL uses CaseForge HMAC seed and nonce and stores an idempotent result",()=>{
  assert.ok(migration.includes("extensions.hmac("));
  assert.ok(migration.includes("v_client_seed || ':' || v_nonce::text"));
  assert.ok(migration.includes("v_roll < v_threshold"));
  assert.ok(migration.includes("where ua.request_id = p_request_id and ua.steam_id = p_steam_id"));
  assert.ok(migration.includes("awarded_inventory_id"));
});

test("FALCON keeps its existing 90 percent formula and 75 percent ceiling",()=>{
  assert.ok(migration.includes("* 90), 2"));
  assert.ok(migration.includes("least(75::numeric"));
  assert.ok(!html.includes("90% ×"));
});
