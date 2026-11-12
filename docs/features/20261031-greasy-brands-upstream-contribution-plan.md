# Greasy brands — upstream contribution: status

Read [20261031-greasy-brands-upstream/20261031-greasy-brands-upstream.md](./20261031-greasy-brands-upstream/20261031-greasy-brands-upstream.md)
for the artifact: algorithm, patch, evidence, verification, process, risks, links.
This file stays as the entry point for documents that already link here.

Szkrabok ships greasy brands itself and depends on nothing here
([20261031-verified-core-and-vendored-evasions-plan.md](./20261031-verified-core-and-vendored-evasions-plan.md), P0 / D8).

## State

Two-commit series against `rebrowser-patches` main `31b5135` (v1.1.3), `playwright-core/1.64.1` only.
Audited twice on 2026-11-11; all findings applied. Every suite in their harness now passes on the host
(`uabrands` 4/4, `webdriver,leaks` 20/20, `detection` 12/12, `scenarios` 6/6, `smoke` 27/27, `nonchromium`
4/4, `python` 11/11), and a real Chrome 157.0.8103.78 capture confirms the three-brand ordering for that
milestone. **Nothing posted.** Text ready in
[20261031-upstream-text.md](./20261031-greasy-brands-upstream/20261031-upstream-text.md).

## Remaining steps

1. Post the issue with both patches attached — outward-facing, needs explicit go-ahead.
2. Optional before posting: a wire-header assertion in `uabrands` (settles the
   `Sec-CH-UA-Full-Version-List` claim). The three-brand capture is done; the milestone floor is not.
3. Optional, later: an issue on `microsoft/playwright` that `calculateUserAgentMetadata` omits `brands`.
4. Optional decision: align szkrabok's shipped block with the upstream variant (derivative-UA skip, opt-out,
   Android `bitness`, 4-part full version) — needs a `REV` bump and a test re-run.
5. Decision: commit this doc set.

## Next session

Nothing left to run. The 2026-11-12 host run closed the four open items: `nonchromium` 4/4, `python` 11/11,
`smoke` 27/27, and a real Chrome 157.0.8103.78 capture (no `sudo` — the `.deb` was extracted with
`dpkg-deb -x`). Results: [runbook](./20261031-greasy-brands-upstream/20261111-host-verification-recipe.md#second-host-run-2026-11-12).

Open by decision only: post the issue, align szkrabok's shipped block with the series, commit this doc set.
