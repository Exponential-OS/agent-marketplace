import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "fs";
import { tmpdir } from "os";
import { dirname, join, resolve } from "path";
import { processInput } from "./handler";

const HANDLER = Bun.fileURLToPath(new URL("./handler.ts", import.meta.url));
const homes: string[] = [];

interface MockComment {
  id: string;
  body: string;
  createdAt: string;
  updatedAt: string;
}

interface MockIssue {
  id: string;
  identifier: string;
  stateName: string;
  comments: MockComment[];
}

function isoMinutesAgo(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString().replace(/\.\d+Z$/, "Z");
}

function tempHome(): string {
  const home = mkdtempSync(join(tmpdir(), "sdlc-work-claim-home-"));
  homes.push(home);
  return home;
}

function claimBody(session: string, heartbeat: string, extra: Partial<{ host: string; branch: string; worktree: string; started: string }> = {}): string {
  return (
    "🤖 SDLC-CLAIM session=" +
    session +
    " host=" +
    (extra.host ?? session + "-host") +
    " branch=" +
    (extra.branch ?? "feat/xos-25") +
    " worktree=" +
    (extra.worktree ?? "/tmp/" + session) +
    " started=" +
    (extra.started ?? heartbeat) +
    " heartbeat=" +
    heartbeat
  );
}

function makeLinearFetch(issue: MockIssue): typeof fetch {
  let nextComment = issue.comments.length + 1;
  const states = [
    { id: "state-backlog", name: "Backlog" },
    { id: "state-progress", name: "In Progress" },
    { id: "state-done", name: "Done" },
  ];

  return (async (_url: RequestInfo | URL, init?: RequestInit) => {
    await Bun.sleep(1);
    const payload = JSON.parse(String(init?.body ?? "{}")) as {
      operationName: string;
      variables: Record<string, any>;
    };

    if (payload.operationName === "IssueByIdentifier") {
      return Response.json({
        data: {
          issue: {
            id: issue.id,
            identifier: issue.identifier,
            state: states.find((state) => state.name === issue.stateName) ?? null,
            team: { states: { nodes: states } },
            comments: {
              nodes: issue.comments.map((comment) => ({ ...comment })),
              pageInfo: { hasNextPage: false, endCursor: null },
            },
          },
        },
      });
    }

    if (payload.operationName === "IssueUpdate") {
      const state = states.find((candidate) => candidate.id === payload.variables.input.stateId);
      if (state) issue.stateName = state.name;
      return Response.json({ data: { issueUpdate: { success: true, issue: { id: issue.id, state } } } });
    }

    if (payload.operationName === "CommentCreate") {
      const now = new Date().toISOString().replace(/\.\d+Z$/, "Z");
      const comment = {
        id: "comment-" + nextComment++,
        body: String(payload.variables.input.body),
        createdAt: now,
        updatedAt: now,
      };
      issue.comments.push(comment);
      return Response.json({ data: { commentCreate: { success: true, comment } } });
    }

    if (payload.operationName === "CommentUpdate") {
      const comment = issue.comments.find((candidate) => candidate.id === payload.variables.id);
      if (!comment) return Response.json({ errors: [{ message: "missing comment" }] }, { status: 200 });
      comment.body = String(payload.variables.input.body);
      comment.updatedAt = new Date().toISOString().replace(/\.\d+Z$/, "Z");
      return Response.json({ data: { commentUpdate: { success: true, comment } } });
    }

    return Response.json({ errors: [{ message: "unknown operation " + payload.operationName }] }, { status: 200 });
  }) as typeof fetch;
}

async function runWithMock(issue: MockIssue, input: Record<string, unknown>, fetchStub = makeLinearFetch(issue)) {
  return await processInput(input, {
    env: { LINEAR_API_KEY: "linear-test-key" },
    fetch: fetchStub,
    homeDir: tempHome(),
  });
}

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true });
  }
});

test("two near-simultaneous claims produce exactly one PASS and one BLOCK", async () => {
  const issue: MockIssue = {
    id: "issue-1",
    identifier: "XOS-25",
    stateName: "Backlog",
    comments: [],
  };
  const base = {
    action: "claim",
    ticket: "XOS-25",
    branch: "feat/xos-25",
    worktree: "/tmp/xos-25",
  };

  const fetchStub = makeLinearFetch(issue);
  const [a, b] = await Promise.all([
    runWithMock(issue, { ...base, session: "session-a", host: "host-a" }, fetchStub),
    runWithMock(issue, { ...base, session: "session-b", host: "host-b" }, fetchStub),
  ]);

  expect([a.verdict, b.verdict].sort()).toEqual(["BLOCK", "PASS"]);
  const activeClaims = issue.comments.filter((comment) => comment.body.startsWith("🤖 SDLC-CLAIM"));
  expect(activeClaims).toHaveLength(1);
});

test("stale claim is reclaimable", async () => {
  const issue: MockIssue = {
    id: "issue-1",
    identifier: "XOS-25",
    stateName: "In Progress",
    comments: [
      {
        id: "comment-1",
        body: claimBody("old-session", isoMinutesAgo(31)),
        createdAt: isoMinutesAgo(31),
        updatedAt: isoMinutesAgo(31),
      },
    ],
  };

  const check = await runWithMock(issue, { action: "check", ticket: "XOS-25", session: "new-session" });
  expect(check.verdict).toBe("PASS");
  expect(check.reclaimable).toBe(true);
  expect(check.message).toContain("reclaimable: stale claim by old-session");

  const claim = await runWithMock(issue, {
    action: "claim",
    ticket: "XOS-25",
    session: "new-session",
    branch: "feat/xos-25-new",
    host: "new-host",
    worktree: "/tmp/new",
  });
  expect(claim.verdict).toBe("PASS");
  expect(issue.comments.filter((comment) => comment.body.startsWith("🤖 SDLC-CLAIM"))[0].body).toContain("session=new-session");
});

test("release frees it", async () => {
  const issue: MockIssue = {
    id: "issue-2",
    identifier: "XOS-26",
    stateName: "Backlog",
    comments: [],
  };

  const claim = await runWithMock(issue, {
    action: "claim",
    ticket: "XOS-26",
    session: "session-a",
    branch: "feat/xos-26",
    host: "host-a",
    worktree: "/tmp/xos-26",
  });
  expect(claim.verdict).toBe("PASS");

  const release = await runWithMock(issue, { action: "release", ticket: "XOS-26", session: "session-a" });
  expect(release.verdict).toBe("PASS");
  expect(issue.comments.filter((comment) => comment.body.startsWith("🤖 SDLC-CLAIM"))).toHaveLength(0);

  const check = await runWithMock(issue, { action: "check", ticket: "XOS-26", session: "session-b" });
  expect(check.verdict).toBe("PASS");
  expect(check.owner_session).toBeNull();
});

test("claim writes an active ship-feature marker", async () => {
  const home = tempHome();
  const issue: MockIssue = {
    id: "issue-3",
    identifier: "XOS-47",
    stateName: "Backlog",
    comments: [],
  };

  const result = await processInput(
    {
      action: "claim",
      ticket: "XOS-47",
      session: "session-marker",
      branch: "feat/xos-47",
      host: "host-a",
      worktree: "/tmp/cyborg-xos47",
    },
    {
      env: { LINEAR_API_KEY: "linear-test-key" },
      fetch: makeLinearFetch(issue),
      homeDir: home,
      now: new Date("2026-06-09T12:00:00Z"),
    }
  );

  expect(result.verdict).toBe("PASS");
  const markerPath = join(home, ".ship-feature", "active", "session-marker.json");
  expect(existsSync(markerPath)).toBe(true);
  expect(JSON.parse(readFileSync(markerPath, "utf8"))).toEqual({
    ticket: "XOS-47",
    session: "session-marker",
    branch: "feat/xos-47",
    started: "2026-06-09T12:00:00Z",
    // XOS-364: claim stamps heartbeat == started. Kept as a strict toEqual rather than
    // relaxed to toMatchObject -- this assertion caught the schema change, which is
    // exactly its job, and loosening it would spend that for nothing.
    heartbeat: "2026-06-09T12:00:00Z",
    worktree: "/tmp/cyborg-xos47",
  });
});

test("release removes the active ship-feature marker", async () => {
  const home = tempHome();
  const issue: MockIssue = {
    id: "issue-4",
    identifier: "XOS-48",
    stateName: "Backlog",
    comments: [],
  };
  const fetchStub = makeLinearFetch(issue);

  const claim = await processInput(
    {
      action: "claim",
      ticket: "XOS-48",
      session: "session-release",
      branch: "feat/xos-48",
      host: "host-a",
      worktree: "/tmp/cyborg-xos48",
    },
    { env: { LINEAR_API_KEY: "linear-test-key" }, fetch: fetchStub, homeDir: home }
  );
  expect(claim.verdict).toBe("PASS");
  const markerPath = join(home, ".ship-feature", "active", "session-release.json");
  expect(existsSync(markerPath)).toBe(true);

  const release = await processInput(
    { action: "release", ticket: "XOS-48", session: "session-release" },
    { env: { LINEAR_API_KEY: "linear-test-key" }, fetch: fetchStub, homeDir: home }
  );
  expect(release.verdict).toBe("PASS");
  expect(existsSync(markerPath)).toBe(false);
});

test("complete posts completion comment, sets Done, and removes marker", async () => {
  const home = tempHome();
  const issue: MockIssue = {
    id: "issue-5",
    identifier: "XOS-49",
    stateName: "Backlog",
    comments: [],
  };
  const fetchStub = makeLinearFetch(issue);

  const claim = await processInput(
    {
      action: "claim",
      ticket: "XOS-49",
      session: "session-complete",
      branch: "feat/xos-49",
      host: "host-a",
      worktree: "/tmp/cyborg-xos49",
    },
    { env: { LINEAR_API_KEY: "linear-test-key" }, fetch: fetchStub, homeDir: home }
  );
  expect(claim.verdict).toBe("PASS");
  const markerPath = join(home, ".ship-feature", "active", "session-complete.json");
  expect(existsSync(markerPath)).toBe(true);

  const complete = await processInput(
    {
      action: "complete",
      ticket: "XOS-49",
      session: "session-complete",
      host: "host-a",
      summary: "added hard gate",
      pr_url: "https://github.com/acme/repo/pull/49",
      findings: "tests green",
    },
    { env: { LINEAR_API_KEY: "linear-test-key" }, fetch: fetchStub, homeDir: home }
  );

  expect(complete.verdict).toBe("PASS");
  expect(issue.stateName).toBe("Done");
  expect(issue.comments.some((comment) => comment.body === "✅ Completed by session session-complete on host-a. Fixed: added hard gate. PR: https://github.com/acme/repo/pull/49. Findings: tests green.")).toBe(true);
  expect(existsSync(markerPath)).toBe(false);
});

test("missing LINEAR_API_KEY exits 1 with remediation", async () => {
  const home = tempHome();
  const proc = Bun.spawn({
    cmd: [
      "bun",
      HANDLER,
      JSON.stringify({
        action: "check",
        ticket: "XOS-25",
        session: "session-a",
      }),
    ],
    env: {
      PATH: process.env.PATH,
      HOME: home,
      USERPROFILE: home,
      LINEAR_API_KEY: "",
    },
    stdout: "pipe",
    stderr: "pipe",
  });

  const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  const output = JSON.parse(stdout.trim()) as { verdict: string; message: string };
  expect(exitCode).toBe(1);
  expect(output.verdict).toBe("BLOCK");
  // XOS-414 (decision A: Linear stays REQUIRED). This message is the product's
  // onboarding for every buyer without Linear — it is the first thing they see,
  // before any docs they chose to read. Assertions updated from the previous copy,
  // which named an env var and used internal vocabulary.
  expect(output.message).toContain("WHAT:");
  expect(output.message).toContain("HOW:");
  expect(output.message).toMatch(/requires a Linear/i);   // a PRODUCT prerequisite
  expect(output.message).toMatch(/account/i);             // not merely a key
  expect(output.message).toMatch(/ticket/i);              // and a ticket to claim
  expect(output.message).toContain("Settings → API");     // where to get the key
  // the jargon a first-time buyer cannot parse is gone
  expect(output.message).not.toMatch(/cross-machine claim coordination/i);
  expect(stderr).not.toMatch(/cross-machine claim coordination/i);
});

test("CLI exits 1 when processInput returns a validation BLOCK", async () => {
  const home = tempHome();
  const proc = Bun.spawn({
    cmd: [
      "bun",
      HANDLER,
      JSON.stringify({
        ticket: "XOS-25",
        session: "session-a",
      }),
    ],
    env: {
      PATH: process.env.PATH,
      HOME: home,
      USERPROFILE: home,
      LINEAR_API_KEY: "linear-test-key",
    },
    stdout: "pipe",
    stderr: "pipe",
  });

  const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  const output = JSON.parse(stdout.trim()) as { verdict: string; message: string };
  expect(exitCode).toBe(1);
  expect(output.verdict).toBe("BLOCK");
  expect(output.message).toContain("WHAT: required field action is missing.");
  expect(output.message).toContain("HOW:");
  expect(stderr).toContain("required field action is missing");
});

// XOS-414 criterion 2c: decision A requires the prerequisite stated "loudly and up
// front". Section ORDER is checked by the spec; this pins LOUDNESS — the section's own
// opening must state the consequence, not merely list requirements. Lives here because
// this rule IS the Linear requirement's enforcement point.
test("XOS-414: README states the consequence loudly, and before Ownership", () => {
  const readme = readFileSync(join(import.meta.dir, "../../README.md"), "utf8");
  const lines = readme.split("\n");
  const pre = lines.findIndex(l => l.startsWith("## Prerequisites"));
  const own = lines.findIndex(l => l.startsWith("## Ownership"));
  expect(pre).toBeGreaterThan(-1);
  expect(own).toBeGreaterThan(-1);
  expect(pre).toBeLessThan(own);                                  // up front
  const section = lines.slice(pre, own).join("\n");
  expect(section).toMatch(/will not run without these/i);         // loudly
  expect(section).toMatch(/LINEAR_API_KEY/);                      // names the key
  // the section must name all three prerequisites the failure message names, so the
  // two surfaces cannot drift (Gate-A.7 cycle 2)
  expect(section).toMatch(/account/i);
  expect(section).toMatch(/ticket/i);
  // decision A's third clause: "instead of CLAIMING PORTABILITY". The original defect
  // was README asserting installs were "portable across machines", which reads as
  // "works anywhere". That unqualified claim must not come back.
  expect(readme).not.toMatch(/so installs are portable across machines/i);
  expect(readme).toMatch(/Portable paths are not the same as portable dependencies/i);
});


// XOS-364. `heartbeatTicket` had NO test of any kind before this, which is how the marker
// never learned about heartbeats: the Linear comment was refreshed and the local file that
// the PreToolUse gates actually read was left at its claim-time stamp forever.
test("XOS-364: heartbeat moves the marker's liveness stamp and preserves started", async () => {
  const home = tempHome();
  const issue: MockIssue = {
    id: "issue-hb",
    identifier: "XOS-364",
    stateName: "Backlog",
    comments: [],
  };
  const fetch = makeLinearFetch(issue);

  // Claim first, so the SDLC-CLAIM comment and the marker are both created by the real code
  // path rather than hand-seeded -- a seeded comment tests the mock, not the handler.
  const claimed = await processInput(
    { action: "claim", ticket: "XOS-364", session: "session-hb", branch: "fix/x", host: "h", worktree: "/tmp/wt-364" },
    { env: { LINEAR_API_KEY: "k" }, fetch, homeDir: home, now: new Date("2026-06-09T12:00:00Z") }
  );
  expect(claimed.verdict).toBe("PASS");

  const markerPath = join(home, ".ship-feature", "active", "session-hb.json");
  expect(JSON.parse(readFileSync(markerPath, "utf8")).heartbeat).toBe("2026-06-09T12:00:00Z");

  const beat = await processInput(
    { action: "heartbeat", ticket: "XOS-364", session: "session-hb", host: "h" },
    { env: { LINEAR_API_KEY: "k" }, fetch, homeDir: home, now: new Date("2026-06-09T15:30:00Z") }
  );
  expect(beat.verdict).toBe("PASS");

  const marker = JSON.parse(readFileSync(markerPath, "utf8"));
  expect(marker.heartbeat).toBe("2026-06-09T15:30:00Z");
  expect(marker.started).toBe("2026-06-09T12:00:00Z");
  expect(marker.ticket).toBe("XOS-364");

  // A heartbeat payload carries no branch/worktree, so the refresh must MERGE rather than
  // rebuild from input. Dogfooding the first version of this change emitted
  // `"branch": "", "worktree": ""` over a claim that had set them -- and cost-routing-gate
  // scopes on `worktree`, so blanking it silently unscopes that gate mid-run.
  expect(marker.branch).toBe("fix/x");
  expect(marker.worktree).toBe("/tmp/wt-364");
});

test("XOS-364: heartbeat does NOT refresh the marker when another session holds the ticket", async () => {
  const home = tempHome();
  const issue: MockIssue = {
    id: "issue-hb2",
    identifier: "XOS-364",
    stateName: "In Progress",
    comments: [
      {
        id: "comment-other",
        body: claimBody("other-session", isoMinutesAgo(2)),
        createdAt: isoMinutesAgo(2),
        updatedAt: isoMinutesAgo(2),
      },
    ],
  };

  const result = await processInput(
    { action: "heartbeat", ticket: "XOS-364", session: "session-loser", host: "h" },
    { env: { LINEAR_API_KEY: "k" }, fetch: makeLinearFetch(issue), homeDir: home, now: new Date("2026-06-09T12:00:00Z") }
  );

  expect(result.message).toContain("WARN");
  // A session that does not hold the ticket must not acquire local liveness: refreshing
  // here would let a lost claim keep looking live to every PreToolUse gate on the machine.
  expect(existsSync(join(home, ".ship-feature", "active", "session-loser.json"))).toBe(false);
});


test("XOS-364: a traversal-shaped session id cannot escape the active directory", async () => {
  const home = tempHome();
  const issue: MockIssue = { id: "issue-tr", identifier: "XOS-364", stateName: "Backlog", comments: [] };

  const result = await processInput(
    {
      action: "claim",
      ticket: "XOS-364",
      session: "../../../../etc/passwd",
      branch: "fix/x",
      host: "h",
      worktree: "/tmp/wt-364",
    },
    { env: { LINEAR_API_KEY: "k" }, fetch: makeLinearFetch(issue), homeDir: home, now: new Date("2026-06-09T12:00:00Z") }
  );

  // Whatever the verdict, nothing may be written outside ~/.ship-feature/active. The
  // sanitizer flattens the separators, so the marker lands inside as a flat filename.
  expect(existsSync(join(home, "etc", "passwd"))).toBe(false);
  expect(existsSync("/etc/passwd.json")).toBe(false);
  if (result.verdict === "PASS") {
    const dir = join(home, ".ship-feature", "active");
    const written = readdirSync(dir);
    expect(written.length).toBe(1);
    // The sanitizer FLATTENS rather than rejects, so the name keeps literal dots:
    // "../../../../etc/passwd" -> ".._.._.._.._etc_passwd.json". That is correct and
    // harmless -- dots in a flat filename are just characters. What must hold is that no
    // SEPARATOR survived, so the entry is a direct child of the active directory and
    // cannot denote a path above it.
    expect(written[0]).not.toContain("/");
    expect(written[0]).not.toContain("\\");
    expect(dirname(resolve(join(dir, written[0] as string)))).toBe(resolve(dir));
  }
});
