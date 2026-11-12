# Verification trail: greasy-brands upstream artifact (first pass, 2026-11-11)

This is the record of the first audit pass over the artifact offered to `rebrowser/rebrowser-patches`.
The canonical description — algorithm, patch contents, evidence, verification commands, process and risks —
lives in the [feature doc](./20261031-greasy-brands-upstream.md); the commands themselves are in the
[host verification runbook](./20261111-host-verification-recipe.md). The second, adversarial pass is
[20261111-audit.md](./20261111-audit.md). Nothing was ever posted.

## What this pass established

| Check | Result |
|-------|--------|
| Series applies to upstream main `31b5135` | clean (0001, then 0002 on top) |
| `port.mjs playwright-core 1.64.1 --regen` | `tsc --noEmit` pass; original build == npm tarball; tarball + `lib.patch` == patched build |
| Determinism | second `--regen` → both patch files identical to repo |
| Their harness, `--suites uabrands` | 4/4 gates on Chrome for Testing 158.0.8127.18 |
| `--suites webdriver,leaks` on the same build | 20/20 gates |
| Bundle-level call of `calculateUserAgentMetadata` | desktop/Android Chrome patched; ten derivative UA variants untouched; opt-out and no-UA paths clean |

## Defects found here and fixed

| # | Defect | Fix |
|---|--------|-----|
| 1 | Commit author was the sandbox placeholder `Claude <myemail@example.com>` | `Pablo Vitasso <4544017+PabloVitasso@users.noreply.github.com>` |
| 2 | Brands-only patch left `fullVersionList` and the `Sec-CH-UA-Full-Version-List` header on the binary's build | added commit 2 (`fullVersionList`, `fullVersion`, `bitness`); suite gates extended |
| 3 | `uabrands` was registered in `tests/lib/cli.mjs` and `tests/run.mjs` but not in `.github/workflows/ci.yml`, which lists every suite explicitly — the regression would never run upstream | added to the CI suite list |
| 4 | Draft pointed at base `00c62cd` (2026-10-19); upstream main is `31b5135` (v1.1.3) | corrected, series re-verified |
| 5 | Two `TODO(host)` blocks | filled from the measured runs |
| 6 | Merge-count claim ("40 merged PRs, all maintainer") | wrong window; corrected to 10 merged of 13 closed, all `rebrowsernet` |

## Network-heavy run (2026-11-11, same day)

| Suite | Result |
|-------|--------|
| `build-packages` with puppeteer targets | 5 tarballs; playwright-core integrity unchanged by the extra targets |
| `detection` (puppeteer 25.16.0 + playwright 1.64.102) | 12/12 gates |
| `scenarios` | 6/6 gates |
| `smoke` | 26/27 — only `rebrowser-puppeteer/postinstall-browser`, which needs ~330 MB from `storage.googleapis.com` inside a 600 s npm timeout (measured 139–308 KB/s). Warm-cache control install: 3 s, both browsers reported. |
| `nonchromium` | not run — the firefox/webkit install for 1.64.1 was aborted mid-download |
| `python` | not run |

## Corrections made to this pass's own claims

- The algorithm was first taken from recalled `Sec-CH-UA` values. It is now read element by element from
  `components/embedder_support/user_agent_utils.cc` on `main` (see the feature doc's algorithm table).
- The shipped szkrabok block and the upstream series are not the same surface; the feature doc lists the
  four differences.

## Not done here

- No post was made, no branch pushed to the upstream repo, no PR opened.
- The `uabrands` suite needs a browser, so it runs on the host only, not in a sandbox.

## Second pass (2026-11-12, host)

Closed the four items the first pass left open. Steps 1–8 of the
[runbook](./20261111-host-verification-recipe.md) were re-run first and reproduced the 2026-11-11 results
exactly (base `31b5135`, two commits, 4/4 release unit tests, `--regen` `identical` for both patch files,
`manifests identical: True`, `uabrands` 4/4, `webdriver,leaks` 20/20).

| Item | Result |
|------|--------|
| `nonchromium` (firefox 1555 + webkit 2370) | 4/4 gates |
| `smoke`, both families | 27/27 gates — the 2026-11-11 failure was throughput-bound, not a defect |
| `python` (8 wheels, driver `1.64.0-beta-1791568591000`) | 11/11 gates; the wheel does not contain this series |
| Real Chrome channel capture | Chrome 157.0.8103.78 stable: brands `Not-A.Brand/99`, `Google Chrome/157`, `Chromium/157`; FVL `157.0.8103.78`; the patched bundle returns the same brands and order for that UA, and `157.0.0.0` in the FVL |

What the capture settles: the three-brand ordering, the GREASE character pair and the `{"8","99","24"}`
version for major 157 (audit F2's ordering caveat, for one milestone). What it does not settle: the milestone
floor (F6) — one capture is not a floor — and the FVL build number, which a reduced user agent cannot carry
(risk 2, now measured rather than inferred).
