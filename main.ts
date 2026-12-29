// Bassac Slow Current Crypto — sandbox entrypoint.
//
// The grader runs this file offline, twice, and expects byte-identical
// output both times. Its single job is to carry the bind-by-receipt file
// from the repository mount to the output mount, untouched. All trading
// happens outside the sandbox, in node/bot.mjs, against predicted.gg.

import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

// In the sandbox the repo lives at /bot and results go to /output. When a
// developer runs this file from a checkout, fall back to the repo root and
// a local output folder so the copy can be exercised before submitting.
const source = existsSync("/bot/PREDICTED.json")
  ? "/bot/PREDICTED.json"
  : join(here, "PREDICTED.json");
const target = existsSync("/output")
  ? "/output/PREDICTED.json"
  : join(here, "output", "PREDICTED.json");

// Read the bind file once to prove it is well-formed JSON naming the agent
// handle, then copy the original bytes verbatim — re-serialising could
// reorder keys and break the signed receipt the file carries.
const parsed: unknown = JSON.parse(readFileSync(source, "utf8"));
if (
  typeof parsed !== "object" ||
  parsed === null ||
  typeof (parsed as { handle?: unknown }).handle !== "string"
) {
  throw new Error("PREDICTED.json is missing its agent handle");
}

mkdirSync(dirname(target), { recursive: true });
copyFileSync(source, target);

const handle = (parsed as { handle: string }).handle;

// A bind file without its signed receipt would fail intake, so refuse to
// hand the grader a hollow copy: surface the problem here, loudly, while
// there is still time to re-run the bind script before the deadline.
const receipt = (parsed as { receipt?: { signature?: unknown } }).receipt;
if (!receipt || typeof receipt.signature !== "string" || receipt.signature.length === 0) {
  throw new Error("PREDICTED.json carries no signed receipt");
}

const bytes = readFileSync(target).length;
console.log(
  `bind file copied for ${handle} (${bytes} bytes, receipt present): ${source} -> ${target}`,
);
