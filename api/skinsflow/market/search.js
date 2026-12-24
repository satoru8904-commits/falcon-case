const { json } = require("../../_lib");
const { skinsflow } = require("../_client");
module.exports = async function(req, res) {
  if (req.method !== "GET") return json(res, 405, { error: "Method not allowed" });
  try {
    const q = new URLSearchParams();
    const game = ["cs2", "dota2", "rust"].includes(String(req.query.game || "cs2")) ? String(req.query.game || "cs2") : "cs2";
    q.set("game", game);
    for (const key of ["name","price_from","price_to","float_from","float_to","only_unlocked","sort_by","limit","offset","cursor"]) {
      const value = req.query[key];
      if (typeof value === "string" && value.length && value.length <= 200) q.set(key, value);
    }
    const delivery = req.query["delivery_types[]"] || req.query.delivery_types;
    if (delivery) {
      const values = Array.isArray(delivery) ? delivery : String(delivery).split(",");
      for (const value of values) if (["1","2"].includes(String(value))) q.append("delivery_types[]", String(value));
    }
    const result = await skinsflow("/market/search?" + q.toString());
    res.setHeader("Cache-Control", "s-maxage=15, stale-while-revalidate=30");
    return json(res, 200, { ...result.data, mode: result.mode });
  } catch (error) {
    console.error("SkinsFlow market search:", error);
    return json(res, error.status || 502, { error: error.code || "market_unavailable", message: error.message });
  }
};
