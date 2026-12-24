const { json } = require("../../_lib");
const { skinsflow } = require("../_client");
module.exports = async function(req, res) {
  if (req.method !== "GET") return json(res, 405, { error: "Method not allowed" });
  try {
    const game = ["cs2", "dota2", "rust"].includes(String(req.query.game || "cs2")) ? String(req.query.game || "cs2") : "cs2";
    const result = await skinsflow("/market/items?game=" + encodeURIComponent(game));
    res.setHeader("Cache-Control", "s-maxage=60, stale-while-revalidate=120");
    return json(res, 200, { ...result.data, mode: result.mode });
  } catch (error) {
    console.error("SkinsFlow market items:", error);
    return json(res, error.status || 502, { error: error.code || "market_unavailable", message: error.message });
  }
};
