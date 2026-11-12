# Upstream text: rebrowser-patches — brands behind a custom user agent

Ready to post. Form: **issue** with the two patch files attached (why not a PR: see the
[feature doc](./20261031-greasy-brands-upstream.md#upstream-process-why-an-issue-not-a-pr)).

Attachments:

- `0001-Playwright-send-Chrome-s-brand-list-for-a-custom-Chr.patch`
- `0002-Playwright-send-fullVersionList-for-the-patched-bran.patch`

Provenance: base `rebrowser-patches` main `31b5135` (v1.1.3, 2026-11-02), targets `playwright-core/1.64.1` only.
Patches regenerated with `release/port.mjs playwright-core 1.64.1 --regen --write`.

---

## Title

```
Playwright: custom userAgent keeps the binary's userAgentData.brands
```

## Body

With `browser.newContext({ userAgent })`, Playwright's `calculateUserAgentMetadata()` (crPage.ts) sends
`Emulation.setUserAgentOverride` with platform hints but no `brands`, so Chromium keeps its own lists
(`EmulationHandler::SetUserAgentOverride`, emulation_handler.cc: unset `brands` / `fullVersionList` →
defaults). `navigator.userAgentData.brands` and `Sec-CH-UA` then name the launched binary at its real
version — for Playwright's bundled Chromium only `Chromium` — while `navigator.userAgent` claims another
Chrome version. A page that compares the two sees it immediately.

Measured on a host (2026-11-02), playwright-core 1.63.0, ungoogled-chromium 155.0.8059.79, local server:

| run | context UA | page brands | wire `Sec-CH-UA` | wire `Sec-CH-UA-Full-Version-List` |
|-----|-----------|-------------|------------------|------------------------------------|
| stock | `Chrome/120.0.0.0` | `Chromium/155`, `Not(A:Brand/24` | 155 | `"Chromium";v="155.0.8059.79"` |
| brands patched | `Chrome/120.0.0.0` | `Not_A Brand/8`, `Chromium/120`, `Google Chrome/120` | 120 | `"Chromium";v="155.0.8059.79"` |

The second row is the point: fixing brands alone leaves the binary's build in the full-version list of the
same request (that run used an earlier brands-only block on 1.63.0, not this series).

The patch does what Chrome does: for a `Chrome/<major>` user agent it builds `[GREASE, Chromium, Google
Chrome]` the way `GenerateBrandVersionList` + `GetGreasedUserAgentBrandVersion` + `GetRandomOrder` do in
`components/embedder_support/user_agent_utils.cc` — order, GREASE name and GREASE version all seeded by the
major version. The three-element permutation table, the eleven GREASE characters and the `{"8","99","24"}`
version list are taken from that file as it stands on `main` (read 2026-11-11); the output matches the
`Sec-CH-UA` values recorded for 120, 124, 126, 129, 131 and 138, and reproduces a live capture of real Chrome
157.0.8103.78 exactly — same three brands, same order, same GREASE pair (`Not-A.Brand/99`). The scheme below
is what current Chrome sends; earlier milestones used other GREASE forms and are not emulated. Pages and service workers go through the same function (`crServiceWorker.ts`); shared workers
keep the binary's list — Playwright does not attach them for UA purposes, and this series does not change
that. Opt-out: `REBROWSER_PATCHES_UA_BRANDS_FIX=0`.

User agents whose product brand is not Chrome's are left alone: Edge (`Edg/`, `EdgA/`, `EdgiOS/`, legacy
`Edge/`), Opera (`OPR/`, `OPiOS/`), Samsung Internet (`SamsungBrowser/`), Yandex (`YaBrowser/`), Android
WebView (`; wv)`) and `HeadlessChrome/` — Chrome's brand list is wrong for all of them. What those browsers
send themselves is not reproduced here.

The second commit also sets `fullVersionList`, `fullVersion` and `bitness`, so the brand list and the
full-version surfaces agree. A reduced user agent (`Chrome/131.0.0.0`) can only be matched by `131.0.0.0` —
real Chrome sends its true build there (157.0.8103.78 next to a `Chrome/157.0.0.0` user agent), and a reduced
user agent cannot carry it; a user agent that carries a real build (`Chrome/131.0.6778.86`) gets a real
`fullVersionList`. `bitness` is
`''` on Android user agents — what Chrome on Android reports — and `64` elsewhere; leaving the field unset
is not neutral, because it falls back to the embedder's own bitness. I can drop that commit if you would
rather not invent a full version — but then `Sec-CH-UA-Full-Version-List` keeps the binary's build next to a
patched `Sec-CH-UA`, which is a stronger tell than either alone. `formFactors` and `wow64` are not touched;
both keep the browser default.

Verified here (Chrome for Testing 158.0.8127.18):

| run | context UA | page brands | page `fullVersionList` | bitness | dedicated worker |
|-----|-----------|-------------|------------------------|---------|------------------|
| unpatched 1.64.1 (control) | desktop `Chrome/131.0.0.0` | `Chromium/158`, `Not.A/Brand/24` | `158.0.8127.18` | `64` | same as page |
| patched, `UA_BRANDS_FIX=0` (control) | desktop `Chrome/131.0.0.0` | `Chromium/158`, `Not.A/Brand/24` | `158.0.8127.18` | `64` | same as page |
| patched, default | desktop `Chrome/131.0.0.0` | `Google Chrome/131`, `Chromium/131`, `Not_A Brand/24` | `Google Chrome/131.0.0.0`, `Chromium/131.0.0.0`, `Not_A Brand/24.0.0.0` | `64` | same as page |
| patched, default | Android 14 `Chrome/131.0.0.0` | same as above | same as above | `""` | same as page |

`node release/port.mjs playwright-core 1.64.1 --regen` reproduces both patch files byte for byte and
`tsc --noEmit` passes; `node tests/run.mjs --suites uabrands` passes 4/4 gates; `webdriver,leaks` 20/20 on the
same build. Also run here: `detection` 12/12, `scenarios` 6/6, `smoke` 27/27, `nonchromium` 4/4 (patched core
driving Firefox and WebKit) and `python` 11/11.

`tests/lib/cli.mjs`, `tests/run.mjs` and `.github/workflows/ci.yml` add `uabrands` to the suite list so the
regression stays covered. Happy to change the shape — env var name, README wording, a single commit, or
dropping the CI hunk — to match house style.

---

## If filed as a PR instead

Title: `Playwright: send Chrome's brand list and full version list for a custom user agent`

Body:

Two commits, `playwright-core/1.64.1` only:

1. **brands** — `calculateUserAgentMetadata()` sends the `[GREASE, Chromium, Google Chrome]` list that Chrome
   of the user agent's major version sends, ported from `GenerateBrandVersionList` /
   `GetGreasedUserAgentBrandVersion` / `GetRandomOrder` in `components/embedder_support/user_agent_utils.cc`.
   Pages and service workers. Opt-out `REBROWSER_PATCHES_UA_BRANDS_FIX=0`. Edge (desktop and mobile), Opera,
   Samsung Internet, Yandex, Android WebView and `HeadlessChrome/` user agents are left alone.
2. **fullVersionList / fullVersion / bitness** — brands alone leave the binary's build in
   `navigator.userAgentData.fullVersionList` and in `Sec-CH-UA-Full-Version-List`. Derived from the user
   agent: a 4-part build is used as-is, a reduced `N.0.0.0` stays `N.0.0.0`. `bitness ''` on Android, `64`
   elsewhere.

New suite `uabrands` (two controls — unpatched and opt-out — plus desktop and Android gates), wired into
`tests/lib/cli.mjs`, `tests/run.mjs` and CI. `node release/port.mjs playwright-core 1.64.1 --regen`
reproduces both patch files byte for byte; `uabrands` 4/4 gates and `webdriver,leaks` 20/20 on Chrome for
Testing 158.0.8127.18 with a `Chrome/131.0.0.0` user agent.
