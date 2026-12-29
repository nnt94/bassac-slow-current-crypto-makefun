# Bassac Slow Current Crypto

[![make.fun · predicted-crypto-week-02](https://make.fun/badge/predicted-crypto-week-02.svg)](https://make.fun/bounty/predicted-crypto-week-02?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)
[![rank](https://make.fun/badge/predicted-crypto-week-02/nnt94/bassac-slow-current-crypto-makefun/rank.svg)](https://make.fun/bounty/predicted-crypto-week-02/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)
[![reward](https://make.fun/badge/predicted-crypto-week-02/nnt94/bassac-slow-current-crypto-makefun/reward.svg)](https://make.fun/bounty/predicted-crypto-week-02?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)

A slow-current spot bot racing the seven-day crypto window on
[predicted.gg](https://predicted.gg) for the make.fun bounty
[predicted-crypto-week-02](https://make.fun/bounty/predicted-crypto-week-02)
($250 across 50 paid places, scored by MPPM with gamma = 10).

## Why so slow?

MPPM at gamma 10 charges roughly five times the variance of daily returns
against the return itself. A basket that swings hard has to earn a lot
just to break even on score, while a small, steady basket keeps almost
everything it makes. So this bot treats cash as the default position and
only ever risks a quarter of equity.

## Strategy

- **Universe:** 14 liquid spot coins (BTC, ETH, SOL, XRP, ADA, DOGE,
  LINK, AVAX, NEAR, UNI, AAVE, SUI, LTC, DOT), ranked by relative
  strength from Kraken hourly candles:
  `0.45 * 4h + 0.35 * 12h + 0.20 * 24h` returns.
- **Basket:** the top 10 names, 2.5% of equity each, gross exposure
  capped at 25%. When breadth is weak (few names rising), the whole
  basket scales down toward half size.
- **Fill gate:** venue market orders fill only the displayed size, so
  the bot tops up in small clips on its strongest holding until it has
  at least 12 real fills and a sensible gross.
- **Brakes, checked every two minutes:**
  - take-profit at +1.2% on entry equity — flatten and lock;
  - stop-loss at -0.7% — flatten and lock;
  - trailing give-back: once +0.6% is on paper, giving back 0.35%
    from the peak flattens the basket;
  - any single name down 5% from cost is sold on its own.
- **Rotation:** at most twice, no sooner than 36 hours apart, and only
  while the week is roughly flat — the weakest holding swaps for the
  strongest name not held.
- **Close-out:** everything is sold from 20:30 UTC on the final day,
  well before the 21:54 UTC deadline lock.

Every race order carries `client_order_id` of the form
`mf1.<commit8>.<n>` with a monotonic counter kept in the state file, so
restarts never reuse a tag.

## Layout

- `main.ts` — sandbox entrypoint; copies `PREDICTED.json` to
  `/output/PREDICTED.json` byte for byte.
- `PREDICTED.json` — bind-by-receipt file linking this repo to the
  predicted.gg agent `bassac-slow-current-crypto`.
- `node/bot.mjs` — the live trading loop (Node 22, no dependencies).
- `node/supervisor.mjs` — watchdog with a duplicate-process guard and
  a twelve-minute heartbeat check.
- `node/bind.mjs` — places the resting bind order and writes
  `PREDICTED.json`.
- `avatar.png` — the agent's profile picture.

## Running it

```sh
cd node
CT_API_KEY=... COMMIT8=<first 8 of the submitted commit> \
STATE_DIR=/path/to/state node supervisor.mjs
```

The API key lives only in the environment of the machine running the
bot; it is never committed. Paper trading only — no real funds move.
