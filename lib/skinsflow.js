const { env } = require("./api");

function credentials() {
  const configuredMode = String(process.env.SKINSFLOW_MODE || "").trim().toLowerCase();
  // Production must never silently fall back to simulated/test market data.
  // Preview and local development remain in test mode unless explicitly configured.
  const mode = configuredMode || (process.env.VERCEL_ENV === "production" ? "live" : "test");
  const test = mode !== "live";
  const clientId = env("SKINSFLOW_CLIENT_ID");
  const clientSecret = test
    ? (process.env.SKINSFLOW_TEST_SECRET || env("SKINSFLOW_API_SECRET"))
    : (process.env.SKINSFLOW_API_SECRET || env("SKINSFLOW_CLIENT_SECRET"));
  return { mode: test ? "test" : "live", clientId, clientSecret };
}

async function skinsflow(path, options = {}) {
  const { mode, clientId, clientSecret } = credentials();
  let response;
  // SkinsFlow occasionally returns transient gateway errors while its live market is busy.
  // Retry only gateway/service failures; validation/authentication errors remain immediate.
  for (let attempt = 0; attempt < 3; attempt++) {
    response = await fetch("https://api.skinsflow.com/v1" + path, {
      method: options.method || "GET",
      headers: {
        "X-Client-Id": clientId,
        "X-Client-Secret": clientSecret,
        ...(options.body ? { "Content-Type": "application/json" } : {})
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {})
    });
    if (![502, 503, 504].includes(response.status) || attempt === 2) break;
    await new Promise(resolve => setTimeout(resolve, 300 * (attempt + 1)));
  }
  const text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text.slice(0, 1000) }; }
  if (!response.ok) {
    const error = new Error(data?.error?.message || data?.message || "SkinsFlow request failed");
    error.status = response.status;
    error.code = data?.error?.code || "skinsflow_error";
    error.param = data?.error?.param || null;
    error.providerDetails = data?.error || null;
    throw error;
  }
  return { data, mode, status: response.status };
}
module.exports = { skinsflow, credentials };
