#!/usr/bin/env node
// Usage: node checks/verify.mjs --prefix race-tf- <wave>
import { WAVES, runCheck } from "./checks.mjs";

const args = process.argv.slice(2);
const i = args.indexOf("--prefix");
const prefix = i >= 0 ? args[i + 1] : undefined;
const rest = args.filter((_, j) => i < 0 || (j !== i && j !== i + 1));
const wave = Number(rest[0]);

if (!prefix || rest.length !== 1 || !Number.isInteger(wave) || wave < 1 || wave > WAVES.length) {
  console.error(`usage: node checks/verify.mjs --prefix <prefix> <wave 1-${WAVES.length}>`);
  process.exit(2);
}

const results = await Promise.all(WAVES.filter((w) => w.wave <= wave).map((w) => runCheck(w.wave, { prefix, settleMs: 10_000 })));
for (const r of results) {
  const { label } = WAVES.find((w) => w.wave === r.wave);
  console.log(`${r.ok ? "✓" : "✗"} ${r.wave} ${label}  ${r.detail}`);
}
process.exit(results.every((r) => r.ok) ? 0 : 1);
