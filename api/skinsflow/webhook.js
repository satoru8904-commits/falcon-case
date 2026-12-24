const crypto = require("crypto");
const { env, db, json } = require("../_lib");

module.exports.config = { api: { bodyParser: false } };

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", chunk => {
      size += chunk.length;
      if (size > 1024 * 1024) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function verifySignature(rawBody, header, secret) {
  if (!header) return false;
  const parts = header.split(",").map(part => part.trim().split("=", 2));
  const timestamp = parts.find(([key]) => key === "t")?.[1];
  const signatures = parts.filter(([key]) => key === "v1").map(([, value]) => value);
  if (!timestamp || !/^\\d+$/.test(timestamp) || signatures.length === 0) return false;
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const expected = crypto.createHmac("sha256", secret)
    .update(timestamp + ".")
    .update(rawBody)
    .digest("hex");
  const expectedBuffer = Buffer.from(expected, "hex");
  return signatures.some(signature => {
    if (!/^[a-f0-9]{64}$/i.test(signature)) return false;
    const supplied = Buffer.from(signature, "hex");
    return supplied.length === expectedBuffer.length &&
      crypto.timingSafeEqual(expectedBuffer, supplied);
  });
}

module.exports = async function skinsflowWebhook(req, res) {
  if (req.method !== "POST") return json(res, 405, { error: "Method not allowed" });
  try {
    const rawBody = await readRawBody(req);
    const signature = req.headers["skinsflow-signature"];
    if (!verifySignature(rawBody, signature, env("SKINSFLOW_WEBHOOK_SECRET"))) {
      return json(res, 400, { error: "Invalid webhook signature" });
    }

    let event;
    try {
      event = JSON.parse(rawBody.toString("utf8"));
    } catch {
      return json(res, 400, { error: "Invalid JSON" });
    }

    const eventId = req.headers["skinsflow-event-id"] || event.event_id;
    const deliveryId = req.headers["skinsflow-delivery"] || event.id;
    const eventType = req.headers["skinsflow-event"] || event.type || "unknown";
    if (!eventId || typeof eventId !== "string") {
      return json(res, 400, { error: "Missing event ID" });
    }

    await db("skinsflow_webhook_events", {
      method: "POST",
      body: JSON.stringify({
        event_id: eventId,
        delivery_id: typeof deliveryId === "string" ? deliveryId : null,
        event_type: String(eventType).slice(0, 120),
        livemode: event.livemode === true,
        payload: event
      }),
      headers: { Prefer: "resolution=ignore-duplicates,return=minimal" }
    });

    return json(res, 200, { received: true });
  } catch (error) {
    console.error("SkinsFlow webhook error:", error);
    return json(res, 500, { error: "Webhook processing failed" });
  }
};
