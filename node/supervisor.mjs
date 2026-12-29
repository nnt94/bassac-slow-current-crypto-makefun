// Watchdog for the Bassac bot: keeps exactly one bot process alive.
//
// The supervisor owns a pidfile in STATE_DIR. If a live supervisor already
// holds it, this process exits instead of starting a twin — two bots would
// double every order and burn the tagged-order ratio. While running, it
// checks the bot's heartbeat file every minute; a heartbeat older than
// twelve minutes means the bot is wedged, so it is killed and respawned.
// A bot that exits on its own is respawned after a short pause, with a
// cap on rapid restarts so a crash loop cannot hammer the venue.

import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = process.env.STATE_DIR || process.cwd();
const pidPath = join(DIR, "supervisor.pid");
const beatPath = join(DIR, "bot-heartbeat.txt");
const logPath = join(DIR, "supervisor.log");
const botPath = join(dirname(fileURLToPath(import.meta.url)), "bot.mjs");
const STALE_MS = 12 * 60e3;
const CHECK_MS = 60e3;

function log(line) {
  const stamp = new Date().toISOString();
  appendFileSync(logPath, `${stamp} ${line}\n`);
  console.log(stamp, line);
}
function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

// Duplicate guard: refuse to run beside a living supervisor.
if (existsSync(pidPath)) {
  const prior = Number(readFileSync(pidPath, "utf8").trim());
  if (prior && prior !== process.pid && pidAlive(prior)) {
    log(`supervisor ${prior} already running, exiting`);
    process.exit(0);
  }
}
writeFileSync(pidPath, String(process.pid));

let child = null;
let restarts = [];
let stopping = false;

function startBot() {
  child = spawn(process.execPath, [botPath], {
    env: process.env,
    stdio: ["ignore", "inherit", "inherit"],
    detached: false,
  });
  log(`bot started pid=${child.pid}`);
  child.on("exit", (code, signal) => {
    log(`bot exited code=${code} signal=${signal}`);
    child = null;
    if (stopping) return;
    const now = Date.now();
    restarts = restarts.filter((t) => now - t < 3600e3);
    restarts.push(now);
    if (restarts.length > 10) {
      log("more than 10 restarts in an hour, pausing 30 minutes");
      setTimeout(startBot, 30 * 60e3);
    } else {
      setTimeout(startBot, 15e3);
    }
  });
}

function heartbeatAgeMs() {
  try {
    const stamp = Date.parse(readFileSync(beatPath, "utf8").trim());
    return Number.isFinite(stamp) ? Date.now() - stamp : Infinity;
  } catch {
    return Infinity;
  }
}

setInterval(() => {
  if (!child || stopping) return;
  const age = heartbeatAgeMs();
  if (age > STALE_MS) {
    log(`heartbeat stale ${(age / 60e3).toFixed(1)} min, killing bot pid=${child.pid}`);
    child.kill("SIGTERM");
    setTimeout(() => { if (child) child.kill("SIGKILL"); }, 10e3);
  }
}, CHECK_MS);

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    stopping = true;
    log(`supervisor received ${signal}, stopping bot`);
    if (child) child.kill("SIGTERM");
    setTimeout(() => process.exit(0), 1500);
  });
}

log(`supervisor start pid=${process.pid} state_dir=${DIR}`);
startBot();
