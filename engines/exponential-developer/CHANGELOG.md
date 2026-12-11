## [2.2.1] - 2026-12-11 - the skew detector was prescribing a no-op

`ship-feature-publish-gate` exists to catch the case where a plugin has been
published but a session is still running the old bits — the gate behind "shipped
means activated, not merged." It detected that correctly and then handed out a
command that cannot fix it:

```
⚠ STALE: <plugin> installed 2.1.0 < marketplace 2.2.0 — claude plugin install <plugin> && /reload-plugins
```

**`claude plugin install` is a no-op on an already-installed plugin.** Verified live
against a real skew while shipping 2.2.0: it printed *"Plugin is already installed"*
and left `installed_plugins.json` pointing at 2.1.0, with the catalog advertising
2.2.0. Refreshing the marketplace first did not change that — `install` still
no-opped. `claude plugin update` is the command that re-points the install.

So a session that did exactly as instructed would hit the same STALE block on its
next run, having followed the remediation faithfully. The gate was right about the
problem and wrong about the fix, which is worse than silence: it spends the
operator's trust and their time.

Now, in all four places that carried it — the STALE line, the HOW header, the rule
manifest, and Stage 9's ENSURE step:

```
claude plugin marketplace update xos && claude plugin update <plugin>@xos
then /reload-plugins in the session
```

### Three corrections from the cross-family review, one of them a regression I introduced

Codex was asked to verify the CLI claim independently and review the diff. It
confirmed the claim from the published CLI reference and found three things:

1. **A MISSING plugin needs `install`, not `update`** — there is nothing to re-point.
   `missing_install` is a distinct status in this handler with its own test, and the
   first cut of this fix sent it down the update path. That is a regression the review
   caught and a unit test now pins from both directions.
2. **`&& /reload-plugins` was never valid shell.** It is a Claude Code slash command.
   The old string had it too, so this fix was propagating an unrunnable line; it is now
   named as a following step, and a test asserts the `&&` form does not come back.
3. **Qualify the target `<plugin>@xos`** — a bare name is ambiguous when two installed
   marketplaces carry the same plugin name.

The review also tightened the claim itself: "no-op" is too broad, since `install` can
refresh the catalog. What is true, and all this needs, is that it does not close a
version skew for an already-installed plugin at the same scope.

And whether `plugin update` refreshes the catalog on its own is **not determinable from
the documented behaviour** — so the two-step is written out rather than assumed away,
and the code comment says so instead of asserting a mechanism it cannot support. The
first draft of that comment did assert it; that is the same unverified-mechanism habit
that has cost real time before, caught here by a reviewer rather than by a user.

Four mutants killed: install→update for the missing branch, re-chaining the slash
command, plus the two from the positive/negative string pair.

### Why this one is worth a release of its own

Stage 9's whole claim is that shipped means activated across the running swarm. Every
reload bulletin this pipeline has ever broadcast told sessions to run the one command
that leaves them stale. That is the same defect class as the three before it — a check
whose output does not do what it says — except here the check was fine and its
*instruction* was the broken part.

---

