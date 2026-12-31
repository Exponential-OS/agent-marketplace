import { test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loopEnv } from "../scripts/loops/core";
import { buildWrapper } from "../scripts/install-launchd";

test("loop env adds ~/.local/bin so uvx can start linkedin-community", () => {
  expect(loopEnv({ HOME: "/h", PATH: "/usr/bin:/bin" }, () => true).PATH).toBe("/usr/bin:/bin:/h/.local/bin");
  expect(loopEnv({ HOME: "/h", PATH: "/h/.local/bin:/bin" }, () => true).PATH).toBe("/h/.local/bin:/bin");
  expect(loopEnv({ HOME: "/h", PATH: "/bin" }, () => false).PATH).toBe("/bin");
  expect(loopEnv({ HOME: "/h" }, () => true).PATH).toBe("/h/.local/bin");
});

test("generated run-daily.sh finds uvx in ~/.local/bin and keeps the runner exit code", () => {
  const home = mkdtempSync(join(tmpdir(), "bae-path-"));
  const NL = String.fromCharCode(10);
  try {
    const local = join(home, ".local", "bin");
    const plugin = join(home, ".claude", "plugins", "cache", "xos", "brand-amplification", "1.0.0", "scripts");
    mkdirSync(local, { recursive: true }); mkdirSync(plugin, { recursive: true });
    writeFileSync(join(plugin, "background-loop.ts"), "");
    const out = join(home, "out");
    writeFileSync(join(local, "uvx"), "#!/bin/sh" + NL);
    writeFileSync(join(local, "bun"), ["#!/bin/sh", 'command -v uvx > "' + out + '"', 'echo "$PATH" >> "' + out + '"', "exit 7", ""].join(NL));
    chmodSync(join(local, "uvx"), 0o755); chmodSync(join(local, "bun"), 0o755);
    const r = spawnSync("/bin/bash", ["-c", buildWrapper(home)], { encoding: "utf8", env: { HOME: home, PATH: "/usr/bin:/bin" } });
    expect(r.status).toBe(7);
    expect(readFileSync(out, "utf8").trim().split(NL)).toEqual([join(local, "uvx"), "/usr/bin:/bin:" + local]);
    const again = spawnSync("/bin/bash", ["-c", buildWrapper(home)], { encoding: "utf8", env: { HOME: home, PATH: local + ":/usr/bin:/bin" } });
    expect(again.status).toBe(7);
    expect(readFileSync(out, "utf8").trim().split(NL)[1]).toBe(local + ":/usr/bin:/bin");
  } finally { rmSync(home, { recursive: true, force: true }); }
});
