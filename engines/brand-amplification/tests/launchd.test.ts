import { describe, expect, test } from "bun:test";
import { buildPlist, buildWrapper, LABEL } from "../scripts/install-launchd";

const o = { workspace: "/w", hour: 9, minute: 17, live: false, home: "/h", wrapper: "/h/w.sh", log: "/h/l.log", path: "/bin" };
describe("launchd plist", () => {
  test("dry-run by default: BAE_LOOP_LIVE absent; --live sets it", () => {
    expect(buildPlist(o)).not.toContain("BAE_LOOP_LIVE");
    expect(buildPlist({ ...o, live: true })).toContain("<key>BAE_LOOP_LIVE</key><string>1</string>");
  });
  test("daily schedule, label, workspace", () => {
    const x = buildPlist(o);
    expect(x).toContain(`<string>${LABEL}</string>`); expect(x).toContain("<key>Hour</key><integer>9</integer>"); expect(x).toContain("<key>Minute</key><integer>17</integer>");
    expect(x).toContain("<key>BAE_WORKSPACE</key><string>/w</string>");
  });
  test("wrapper resolves newest installed version, fails loudly when absent", () => {
    const w = buildWrapper("/h");
    expect(w).toContain("ls -v"); expect(w).toContain("exit 1"); expect(w).toContain("brand-amplification/*/scripts/background-loop.ts");
  });
});
