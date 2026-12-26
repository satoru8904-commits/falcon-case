const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const html = fs.readFileSync(path.join(__dirname, "..", "upgrade.html"), "utf8");
const api = fs.readFileSync(path.join(__dirname, "..", "api", "upgrade.js"), "utf8");
const migration = fs.readFileSync(path.join(__dirname, "..", "supabase", "migrations", "20261226040000_hellcase_style_multi_item_upgrade.sql"), "utf8");

test("Inventory supports selecting multiple items and select-all/clear", () => {
  assert.match(html, /selectedInventoryIds=new Set\(\)/);
  assert.match(html, /id="selectAllInventory"/);
  assert.match(html, /id="clearInventorySelection"/);
  assert.match(html, /selectedSources\(\)/);
  assert.match(html, /requestUpgradeAttempt\(s\?s\.ids:\[\]/);
});

test("Target multiplier presets, arbitrary multiplier, and auto mode remain available", () => {
  for (const value of ["1.5", "2", "5", "10"]) assert.ok(html.includes('data-multiplier="' + value + '"'));
  assert.ok(html.includes('id="targetMultiplier"'));
  assert.ok(html.includes('id="autoMode"'));
  assert.ok(html.includes('id="autoBudget"'));
  assert.ok(html.includes('id="stopAuto"'));
});

test("API forwards selected inventory IDs to the new atomic server RPC", () => {
  assert.ok(api.includes("p_inventory_ids:inventoryIds"));
  assert.ok(api.includes("inventoryIds.length>100"));
  assert.ok(!api.includes("p_inventory_id:inventoryId"));
});

test("Database RPC locks and consumes all selected items atomically and logs the full selection", () => {
  assert.ok(migration.includes("for update of inv"));
  assert.ok(migration.includes("where inv.id = any(p_inventory_ids)"));
  assert.ok(migration.includes("input_inventory_ids"));
  assert.ok(migration.includes("v_updated_count <> v_selected_count"));
  assert.ok(migration.includes("grant execute on function public.falcon_upgrade_attempt(text, bigint[], bigint, bigint, uuid) to service_role"));
});

test("The upgrade result and chance remain server-authoritative", () => {
  assert.ok(html.includes("await animateServerOutcome(u.result,u.chance,u.roll_number,spinMode,data.wheel)"));
  assert.ok(migration.includes("v_chance := round(least(75::numeric"));
  assert.ok(migration.includes("v_roll := 1 + floor(pg_catalog.random() * 10000)::integer"));
});
