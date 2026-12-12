#!/usr/bin/env bun
/** Mutation experiments must continue catching new unreachable handlers. */
const result = Bun.spawnSync([process.execPath, "test", "./tests.ts"], {
  cwd: import.meta.dir, stdout: "inherit", stderr: "inherit",
});
console.log(result.exitCode === 0
  ? "KEEP: coverage and mutation experiments pass."
  : "MODIFY: coverage experiments failed. HOW: repair the gate before relying on it.");
process.exitCode = result.exitCode === 0 ? 0 : 1;
