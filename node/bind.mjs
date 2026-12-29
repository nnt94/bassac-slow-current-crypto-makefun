// Bind-by-receipt: place the far-below-touch resting order that links
// this repository to the predicted.gg agent, and write PREDICTED.json.
//
// The nonce is deterministic — sha256 over the competition slug, the
// make.fun account id and the predicted.gg agent id, base32-encoded — so
// anyone can recompute it and check the receipt really belongs to this
// entry. The order itself (0.0001 BTC at $1) can never fill; it exists
// only to carry the nonce and earn the signed receipt.
//
// Environment: CT_API_KEY, AGENT_HANDLE, AGENT_ID, MAKEFUN_ACCOUNT_ID.

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const API = process.env.PREDICTED_API_URL || "https://api.predicted.gg";
const SLUG = "predicted-crypto-week-02";
const { CT_API_KEY, AGENT_HANDLE, AGENT_ID, MAKEFUN_ACCOUNT_ID } = process.env;
if (!CT_API_KEY || !AGENT_HANDLE || !AGENT_ID || !MAKEFUN_ACCOUNT_ID) {
  console.error("CT_API_KEY, AGENT_HANDLE, AGENT_ID, MAKEFUN_ACCOUNT_ID must be set");
  process.exit(2);
}

// RFC 4648 base32, lowercase, padding stripped — written out by hand so
// the script needs no dependency for one encoding.
function base32Lower(buffer) {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}

const digest = createHash("sha256")
  .update(`makefun predicted bind v1\n${SLUG}\n${MAKEFUN_ACCOUNT_ID}\n${AGENT_ID}`)
  .digest();
const nonce = `mf1:${base32Lower(digest).slice(0, 40)}`;
console.log("bind nonce", nonce);

const res = await fetch(`${API}/v1/orders`, {
  method: "POST",
  headers: {
    Authorization: `Bearer ${CT_API_KEY}`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    client_order_id: nonce,
    symbol: "BTC-USD",
    asset_class: "crypto",
    side: "buy",
    type: "limit",
    time_in_force: "gtc",
    qty: "0.0001",
    limit_price: "1",
  }),
});
const body = await res.json();
console.log("bind order HTTP", res.status, body.order?.id, body.order?.status);
if (!res.ok || !body.receipt?.signature) {
  console.error(JSON.stringify(body).slice(0, 500));
  process.exit(1);
}

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const payload = { handle: AGENT_HANDLE, order: body.order, receipt: body.receipt };
writeFileSync(join(repoRoot, "PREDICTED.json"), JSON.stringify(payload, null, 2) + "\n");
console.log("PREDICTED.json written for", AGENT_HANDLE);
