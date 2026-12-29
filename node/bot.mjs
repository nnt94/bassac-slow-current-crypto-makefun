// Bassac Slow Current Crypto — live spot bot for predicted.gg.
//
// Idea in one breath: MPPM(gamma=10) punishes variance far more than it
// rewards return, so this bot keeps only a quarter of equity in the market,
// spread over the ten strongest liquid coins, and lets three brakes —
// take-profit, stop-loss and a trailing give-back — cut the basket flat
// long before a bad week can compound. Cash is the default position.
//
// Environment:
//   CT_API_KEY   predicted.gg agent key (required, never committed)
//   COMMIT8      first 8 hex chars of the submitted commit (order tag)
//   STATE_DIR    where state, heartbeat and log files live (default: cwd)
//   PREDICTED_API_URL  API base override (default https://api.predicted.gg)

import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const API = process.env.PREDICTED_API_URL || "https://api.predicted.gg";
const KEY = process.env.CT_API_KEY;
const COMMIT8 = process.env.COMMIT8;
const DIR = process.env.STATE_DIR || process.cwd();
if (!KEY || !COMMIT8) {
  console.error("CT_API_KEY and COMMIT8 must be set");
  process.exit(2);
}

// --- strategy constants -------------------------------------------------
const DEADLINE_MS = Date.parse("2027-01-04T21:54:00Z");
const FLATTEN_FROM_MS = Date.parse("2027-01-04T20:30:00Z"); // flat before lock
const UNIVERSE = [
  "BTC", "ETH", "SOL", "XRP", "ADA", "DOGE", "LINK",
  "AVAX", "NEAR", "UNI", "AAVE", "SUI", "LTC", "DOT",
];
const BASKET_SIZE = 10;          // names held at once
const NAME_WEIGHT = 0.025;       // 2.5% of equity per name at entry
const GROSS_CAP = 0.25;          // never more than 25% of equity invested
const FILL_TARGET = 12;          // race needs >=10 fills; aim a little past
const TAKE_PROFIT = 0.012;       // +1.2% on entry equity: flatten and lock
const STOP_LOSS = -0.007;        // -0.7%: flatten and lock
const TRAIL_ARM = 0.006;         // trail arms once +0.6% is banked on paper
const TRAIL_GIVEBACK = 0.0035;  // ...and fires after giving back 0.35%
const SYMBOL_STOP = -0.05;       // a single name down 5% from cost is sold
const ROTATE_AFTER_MS = 36 * 3600e3;
const MAX_SWAPS = 2;
const LOOP_MS = 120e3;

// --- tiny helpers --------------------------------------------------------
const statePath = join(DIR, "bot-state.json");
const beatPath = join(DIR, "bot-heartbeat.txt");
const logPath = join(DIR, "bot.log");

function log(line) {
  const stamp = new Date().toISOString();
  appendFileSync(logPath, `${stamp} ${line}\n`);
  console.log(stamp, line);
}
function loadState() {
  if (existsSync(statePath)) {
    try { return JSON.parse(readFileSync(statePath, "utf8")); } catch { /* fall through */ }
  }
  return {
    phase: "waiting",      // waiting -> invested -> locked -> flat
    counter: 0,            // monotonic order tag counter
    entryEquity: null,
    peakEquity: null,
    enteredAt: null,
    lastRotateAt: null,
    swaps: 0,
    lockReason: null,
  };
}
function saveState(s) { writeFileSync(statePath, JSON.stringify(s, null, 2)); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(path, options = {}) {
  const res = await fetch(API + path, {
    ...options,
    headers: {
      Authorization: `Bearer ${KEY}`,
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = { raw: text.slice(0, 300) }; }
  return { status: res.status, body };
}

// Kraken public hourly candles give the relative-strength ranking; the
// venue itself serves no quotes. BTC trades as XBT on Kraken.
async function strengthScores() {
  const pairOf = (base) => (base === "BTC" ? "XBTUSD" : `${base}USD`);
  const scores = new Map();
  for (const base of UNIVERSE) {
    try {
      const url = `https://api.kraken.com/0/public/OHLC?pair=${pairOf(base)}&interval=60`;
      const res = await fetch(url);
      const json = await res.json();
      const series = Object.values(json.result || {}).find(Array.isArray);
      if (!series || series.length < 25) continue;
      const closes = series.map((candle) => Number(candle[4]));
      const last = closes[closes.length - 1];
      const back = (hours) => closes[closes.length - 1 - hours];
      const ret = (hours) => last / back(hours) - 1;
      scores.set(base, 0.45 * ret(4) + 0.35 * ret(12) + 0.2 * ret(24));
    } catch { /* a missing name simply drops out of this ranking */ }
    await sleep(350); // stay polite to the public endpoint
  }
  return [...scores.entries()].sort((a, b) => b[1] - a[1]);
}

async function placeOrder(state, fields) {
  state.counter += 1;
  const clientOrderId = `mf1.${COMMIT8}.${state.counter}`;
  const { status, body } = await api("/v1/orders", {
    method: "POST",
    body: JSON.stringify({
      client_order_id: clientOrderId,
      asset_class: "crypto",
      type: "market",
      time_in_force: "gtc",
      ...fields,
    }),
  });
  saveState(state);
  const order = body.order || {};
  log(`order ${clientOrderId} ${fields.side} ${fields.symbol} ` +
      `${fields.notional ? "$" + fields.notional : fields.qty} -> HTTP ${status} ` +
      `${order.status || JSON.stringify(body).slice(0, 160)} filled=${order.filled_qty ?? "?"}`);
  return { status, body };
}

async function accountAndPositions() {
  const acct = await api("/v1/account");
  const pos = await api("/v1/positions");
  const equity = Number(acct.body.equity);
  const positions = (pos.body.items || []).filter(
    (p) => p.asset_class === "crypto" && Number(p.qty) > 0,
  );
  return { equity, positions, fees: Number(acct.body.fees_total || 0) };
}

async function fillCount() {
  const { body } = await api("/v1/fills?limit=200");
  return (body.items || []).filter((f) => f.asset_class === "crypto").length;
}

async function sellEverything(state, positions, reason) {
  for (const p of positions) {
    await placeOrder(state, { symbol: p.symbol, side: "sell", qty: String(p.qty) });
    await sleep(400);
  }
  log(`flattened ${positions.length} positions (${reason})`);
}

async function enterBasket(state, equity) {
  const ranked = await strengthScores();
  if (ranked.length < BASKET_SIZE) {
    log(`ranking too thin (${ranked.length} names), waiting`);
    return false;
  }
  // Breadth: when most of the universe is falling, scale the basket down
  // toward half size instead of catching a falling market at full weight.
  const positive = ranked.filter(([, s]) => s > 0).length / ranked.length;
  const scale = 0.5 + 0.5 * positive;
  const picks = ranked.slice(0, BASKET_SIZE);
  const perName = Math.min(
    equity * NAME_WEIGHT * scale,
    (equity * GROSS_CAP) / BASKET_SIZE,
  );
  log(`entry: breadth=${positive.toFixed(2)} scale=${scale.toFixed(2)} ` +
      `perName=$${perName.toFixed(0)} picks=${picks.map(([b]) => b).join(",")}`);
  for (const [base] of picks) {
    await placeOrder(state, {
      symbol: `${base}-USD`,
      side: "buy",
      notional: perName.toFixed(2),
    });
    await sleep(500);
  }
  state.phase = "invested";
  state.entryEquity = equity;
  state.peakEquity = equity;
  state.enteredAt = Date.now();
  state.lastRotateAt = Date.now();
  saveState(state);
  return true;
}

// Market orders here fill only the displayed size and cancel the rest, so
// the first basket can land well under target weight and short of the
// fill gate. Top up in small clips on the strongest names already held
// until both the fill count and a sensible gross are reached.
async function topUp(state, equity, positions) {
  const fills = await fillCount();
  const gross = positions.reduce(
    (sum, p) => sum + Math.abs(Number(p.market_value ?? p.cost_basis ?? 0)), 0,
  );
  const grossFrac = equity > 0 ? gross / equity : 0;
  if (fills >= FILL_TARGET && grossFrac >= 0.12) return;
  if (grossFrac >= GROSS_CAP) return;
  const held = positions
    .map((p) => p.symbol.replace("-USD", ""))
    .filter((b) => UNIVERSE.includes(b));
  if (!held.length) return;
  const ranked = await strengthScores();
  const best = ranked.map(([b]) => b).find((b) => held.includes(b)) || held[0];
  const clip = Math.min(600, equity * (GROSS_CAP - grossFrac));
  if (clip < 100) return;
  log(`top-up: fills=${fills} gross=${(grossFrac * 100).toFixed(1)}% buy $${clip.toFixed(0)} ${best}`);
  await placeOrder(state, { symbol: `${best}-USD`, side: "buy", notional: clip.toFixed(2) });
}

async function maybeRotate(state, equity, positions) {
  if (state.swaps >= MAX_SWAPS) return;
  if (!state.lastRotateAt || Date.now() - state.lastRotateAt < ROTATE_AFTER_MS) return;
  // Only rotate while the week is roughly flat; a basket already winning
  // or bleeding is left to the brakes, not churned.
  if (equity < 99500 || equity > 100600) return;
  const ranked = await strengthScores();
  if (ranked.length < BASKET_SIZE) return;
  const rankOf = new Map(ranked.map(([b], i) => [b, i]));
  const held = positions.map((p) => ({
    pos: p,
    base: p.symbol.replace("-USD", ""),
    rank: rankOf.get(p.symbol.replace("-USD", "")) ?? 99,
  })).sort((a, b) => b.rank - a.rank);
  const weakest = held[0];
  const challenger = ranked.find(([b]) => !held.some((h) => h.base === b));
  if (!weakest || !challenger || weakest.rank < BASKET_SIZE) return;
  log(`rotate: sell ${weakest.base} (rank ${weakest.rank + 1}), buy ${challenger[0]}`);
  const value = Math.abs(Number(weakest.pos.market_value ?? weakest.pos.cost_basis ?? 0));
  await placeOrder(state, { symbol: weakest.pos.symbol, side: "sell", qty: String(weakest.pos.qty) });
  await sleep(600);
  if (value >= 100) {
    await placeOrder(state, {
      symbol: `${challenger[0]}-USD`, side: "buy",
      notional: Math.min(value, equity * NAME_WEIGHT).toFixed(2),
    });
  }
  state.swaps += 1;
  state.lastRotateAt = Date.now();
  saveState(state);
}

async function tick(state) {
  writeFileSync(beatPath, new Date().toISOString());
  const { equity, positions, fees } = await accountAndPositions();
  if (!Number.isFinite(equity)) { log("account read failed, retry next loop"); return; }
  const now = Date.now();

  if (now >= FLATTEN_FROM_MS && state.phase !== "flat") {
    if (positions.length) await sellEverything(state, positions, "pre-deadline flatten");
    state.phase = "flat";
    saveState(state);
    log(`flat for the deadline lock, equity=${equity.toFixed(2)} fees=${fees.toFixed(2)}`);
    return;
  }
  if (state.phase === "flat" || state.phase === "locked") {
    log(`phase=${state.phase} equity=${equity.toFixed(2)} positions=${positions.length}`);
    return;
  }
  if (state.phase === "waiting") {
    if (positions.length) { // restarted mid-flight: adopt what is held
      state.phase = "invested";
      state.entryEquity = state.entryEquity ?? equity;
      state.peakEquity = Math.max(state.peakEquity ?? equity, equity);
      state.enteredAt = state.enteredAt ?? now;
      state.lastRotateAt = state.lastRotateAt ?? now;
      saveState(state);
      log(`adopted ${positions.length} existing positions, equity=${equity.toFixed(2)}`);
    } else {
      await enterBasket(state, equity);
      return;
    }
  }

  // invested: brakes first, then maintenance
  state.peakEquity = Math.max(state.peakEquity ?? equity, equity);
  const ret = equity / state.entryEquity - 1;
  const fromPeak = equity / state.peakEquity - 1;
  log(`invested equity=${equity.toFixed(2)} ret=${(ret * 100).toFixed(3)}% ` +
      `peak=${state.peakEquity.toFixed(2)} positions=${positions.length} fees=${fees.toFixed(2)}`);

  let brake = null;
  if (ret >= TAKE_PROFIT) brake = "take-profit";
  else if (ret <= STOP_LOSS) brake = "stop-loss";
  else if (state.peakEquity / state.entryEquity - 1 >= TRAIL_ARM && fromPeak <= -TRAIL_GIVEBACK) {
    brake = "trailing give-back";
  }
  if (brake) {
    await sellEverything(state, positions, brake);
    state.phase = "locked";
    state.lockReason = brake;
    saveState(state);
    log(`locked by ${brake} at equity=${equity.toFixed(2)}`);
    return;
  }

  for (const p of positions) {
    const mark = Number(p.mark_price);
    const cost = Number(p.avg_cost);
    if (mark > 0 && cost > 0 && mark / cost - 1 <= SYMBOL_STOP) {
      log(`symbol stop: ${p.symbol} mark=${mark} cost=${cost}`);
      await placeOrder(state, { symbol: p.symbol, side: "sell", qty: String(p.qty) });
      await sleep(400);
    }
  }

  await topUp(state, equity, positions);
  await maybeRotate(state, equity, positions);
  saveState(state);
}

const state = loadState();
log(`bot start phase=${state.phase} counter=${state.counter} commit8=${COMMIT8} ` +
    `deadline=${new Date(DEADLINE_MS).toISOString()}`);
for (;;) {
  try {
    await tick(state);
  } catch (err) {
    log(`tick error: ${err?.message || err}`);
  }
  if (Date.now() > DEADLINE_MS + 3600e3) { log("past deadline +1h, exiting"); break; }
  await sleep(LOOP_MS);
}
