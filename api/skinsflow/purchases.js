const crypto = require("crypto");
const { readSession, db, json } = require("../_lib");
const { skinsflow } = require("./_client");

function validTradeUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === "https:" && u.hostname === "steamcommunity.com" &&
      u.pathname === "/tradeoffer/new/" && /^[0-9]+$/.test(u.searchParams.get("partner") || "") &&
      /^[A-Za-z0-9_-]{8}$/.test(u.searchParams.get("token") || "");
  } catch { return false; }
}

module.exports = async function(req, res) {
  if (req.method !== "POST") return json(res, 405, { error: "Method not allowed" });
  try {
    const session = readSession(req);
    if (!session) return json(res, 401, { error: "Steam sign-in required" });
    const body = req.body || {};
    const itemId = Number(body.item_id);
    const maxPrice = Number(body.max_price_usd);
    const requestId = String(body.request_id || "");
    if (!Number.isSafeInteger(itemId) || itemId <= 0) return json(res, 400, { error: "Invalid item_id" });
    if (!Number.isFinite(maxPrice) || maxPrice <= 0 || maxPrice > 100000) return json(res, 400, { error: "Invalid max_price_usd" });
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) return json(res, 400, { error: "request_id must be a UUID" });

    const profiles = await db("profiles?steam_id=eq." + encodeURIComponent(session.steamId) + "&select=steam_id,steam_trade_url");
    const profile = profiles && profiles[0];
    if (!profile || !validTradeUrl(profile.steam_trade_url || "")) {
      return json(res, 400, { error: "Сначала сохрани действительную Steam Trade URL в профиле." });
    }

    const customId = "fc-" + session.steamId + "-" + requestId;
    const existing = await db("skinsflow_purchases?custom_id=eq." + encodeURIComponent(customId) + "&select=custom_id,purchase_id,status,item_id,max_price_usd&limit=1");
    if (existing && existing[0]) return json(res, 200, { purchase: existing[0], replayed: true });

    const result = await skinsflow("/market/purchases", {
      method: "POST",
      body: {
        custom_id: customId,
        trade_url: profile.steam_trade_url,
        max_price: Math.round(maxPrice * 100) / 100,
        item_id: itemId
      }
    });
    const p = result.data;
    await db("skinsflow_purchases", {
      method: "POST",
      body: JSON.stringify({
        custom_id: customId,
        steam_id: session.steamId,
        purchase_id: p.id || null,
        status: p.status || "unknown",
        item_id: itemId,
        item_name: p.item_name || null,
        max_price_usd: Math.round(maxPrice * 100) / 100,
        mode: result.mode,
        payload: p
      }),
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" }
    });
    return json(res, result.status, { purchase: p, mode: result.mode });
  } catch (error) {
    console.error("SkinsFlow purchase:", error);
    return json(res, error.status || 502, { error: error.code || "purchase_failed", message: error.message });
  }
};
