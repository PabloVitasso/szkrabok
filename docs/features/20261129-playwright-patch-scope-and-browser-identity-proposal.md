# Feature: Report Playwright patch coverage and preserve native browser identity

**Date:** 2026-11-29
**Status:** Proposal. Verified against Szkrabok 3.0.0, local `main` at `e067ee1`, and Playwright 1.65.0. No implementation.
**Related:** [Architecture: Playwright patches](../architecture.md#playwright-patches-patchesplaywright-coreversionpatch), [verified-core plan](./20261031-verified-core-and-vendored-evasions-plan.md).

---

## Problem

`verify-playwright-patches.js` can correctly report that all shipped patches are present while an operator incorrectly reads that as full coverage of upstream Rebrowser. The existing check verifies marker strings, not a browser's behavior or parity with an upstream release.

The browser identity defaults are a separate issue. Without an explicit User-Agent override, the runtime supplies a hard-coded Windows Chrome 120 string to both Chromium and Firefox. Browser-native properties, and some Firefox background requests, still describe Linux and the actual engine.

## Root cause and evidence

| Question | Finding |
|---|---|
| Did installation miss a patch? | No missing marker was found in the resolved Playwright 1.65.0 bundle. The six-marker verifier passed. That does not prove when postinstall ran. |
| Does the local patch match the upstream README? | No. The WebDriver change was present in upstream's October 19, 2026 patch for Playwright 1.64.1 (`955267a5`). Szkrabok regenerated its 1.65.0 diff on November 11 (`8955f64`) using its local generator, which does not implement that change. |
| What did the browsers actually report? | Disposable, headed localhost tests with optional stealth off returned `navigator.webdriver: true` in both Ungoogled Chromium and bundled Firefox. No external detection service was used for these measurements. |
| Where did the identity mismatch come from? | `packages/runtime/config.js` supplies the fallback User-Agent. `packages/runtime/launch.js` carries it into the browser context even without an explicit override. Localhost showed Chromium 156 sending Chrome 120/Windows while `navigator.platform` reported Linux. |
| Did either finding cause the production challenge loop? | Unknown. No vendor decision trace is available. Do not treat a patch marker, a browser property, or a localhost result as proof of a third-party outcome. |

## Proposed design

### 1. Report the shipped patch scope

- Use the existing runtime patch check. In `doctor` and the verifier output, label it **local patch markers**, not upstream parity or a behavioral test.
- Report the resolved Playwright core version and distinguish the local Rebrowser-derived runtime changes from Szkrabok's own User-Agent metadata patches.
- In the architecture and development docs, state what the pinned diff covers, what the verifier proves, and that optional runtime stealth is separate. When reporting a browser property, label it **observed** only if a browser was actually measured.
- Do not add a network lookup to `doctor` or change the MCP result schema for this feature.

### 2. Use the engine's native identity when no override is requested

- Remove the hard-coded fallback from configuration resolution. When there is no explicit override, omit the User-Agent override from the browser launch options and let the engine report its own identity.
- Keep existing explicit overrides and their precedence for compatibility-test callers. Check fresh sessions, saved profiles, and both clone paths; do not assume they resolve defaults identically.
- Treat previously saved User-Agent values of unknown origin as legacy overrides. Do not infer intent by matching a string or silently rewrite profiles, cookies, or site storage. Document how a user can opt into the new default on an existing profile when that is implemented.

## Non-goals

- Hiding `navigator.webdriver`, adding anti-detection patches, or attempting to pass a third-party anti-bot check.
- Changing sandbox or navigation protections, replacing the browser binary, or updating dependencies.
- Automatically migrating profile state or exporting HARs, cookies, or fingerprint identifiers.

## Verification criteria

1. A fully marked bundle is reported as **local patch markers present**. A missing or unreadable marker is still reported as a failure. Nothing claims upstream parity or an unmeasured browser behavior.
2. Fresh, non-stealth Chromium and Firefox launches without a User-Agent override use each engine's native identity in the HTTP request and page API. Verify against an unmodified launch of the same browser build using a loopback fixture; do not pin a literal version string or alter the automation flag.
3. Explicit override precedence and legacy-profile behavior remain covered. Include a regression test proving that a saved profile is not silently rewritten.
4. Runtime probes use a disposable profile, keep sandbox protections enabled, and never contact an external classifier. If a sandboxed browser cannot launch, report the behavioral test as blocked rather than disabling its sandbox.

## Work order

1. Update `packages/runtime/patch-check.js`, `scripts/verify-playwright-patches.js`, and `src/cli/commands/doctor.js` reporting; cover the change in `tests/node/playwright-patches.test.js`.
2. Audit User-Agent resolution in `packages/runtime/config.js` and `packages/runtime/launch.js`; add configuration and localhost regressions before changing the default.
3. Update the architecture, development, and release notes. Document the compatibility impact for callers that relied on the implicit Chrome 120 value.
