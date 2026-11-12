# Feature: greasy brands — Chrome's UA brand list behind a custom user agent

Status: **on szkrabok `main`** — the postinstall patch ships in 3.1.0 (`package.json` and the newest tag are
still 3.0.0). Upstream contribution: **audited twice, fixes applied, ready to post, nothing posted**
(2026-11-11).

Related: [20261031-verified-core-and-vendored-evasions-plan.md](../20261031-verified-core-and-vendored-evasions-plan.md)
(P0 / D8 — greasy brands is szkrabok's own patch; nothing in szkrabok waits on the upstream contribution).

## The leak

`browser.newContext({ userAgent })` makes Playwright send `Emulation.setUserAgentOverride` with platform
hints but no `brands` (and no `fullVersionList`). Chromium's `EmulationHandler::SetUserAgentOverride` treats
an unset list as "keep the browser's own", so a page sees

| surface | value |
|---------|-------|
| `navigator.userAgent` | the override, e.g. `Chrome/120.0.0.0` |
| `navigator.userAgentData.brands` | the binary's own: `Chromium/155`, `Not(A:Brand/24` |
| `navigator.userAgentData.fullVersionList` | the binary's build: `155.0.8059.79` |
| `Sec-CH-UA` header | `"Chromium";v="155", "Not(A:Brand";v="24"` |
| `Sec-CH-UA-Full-Version-List` header | `"Chromium";v="155.0.8059.79"` |

Setting `brands` alone is not enough. With brands fixed to 120 and a 155 binary, `Sec-CH-UA` shows
`Chromium/120` while `Sec-CH-UA-Full-Version-List` still shows `155.0.8059.79` in the same request — the
mismatch just moves to a surface fewer people look at (measured 2026-11-02, see [Evidence](#evidence)).
With a real Chrome channel whose binary major equals the claimed major, stock behaviour is already
self-consistent; every other case is a visible mismatch.

## The algorithm (verified against Chromium source)

Source: [`components/embedder_support/user_agent_utils.cc`](https://chromium.googlesource.com/chromium/src/+/main/components/embedder_support/user_agent_utils.cc)
on `main`, fetched 2026-11-11 (912 lines). Everything below is read from it, not inferred:

| Element | Chromium | Port |
|---------|----------|------|
| GREASE characters | `{" ", "(", ":", "-", ".", "/", ")", ";", "=", "?", "_"}` (11, this order) | same list, `chars` |
| GREASE version | `{"8", "99", "24"}[seed % 3]`; `".0.0.0"` appended for the full-version form | same |
| GREASE brand | `"Not" + chars[seed % 11] + "A" + chars[(seed+1) % 11] + "Brand"` | same |
| Permutation, size 3 | `{{0,1,2},{0,2,1},{1,0,2},{1,2,0},{2,0,1},{2,1,0}}[seed % 6]` | same table, same index |
| Shuffle direction | `shuffled[order[i]] = list[i]` (`ShuffleBrandList`) | `brands[order[i]] = list[i]` |
| List composition | `[GREASE, Chromium, brand]`, then optional `additional_brand_version` | 3 entries; `brand` = `Google Chrome` |
| Seed | `GetUserAgentBrandList` passes `version_info::GetMajorVersionNumber()` | the UA's `Chrome/<major>` |
| Brand version | `kFullVersion ? full_version : major_version` for Chromium and the product brand; GREASE always gets `.0.0.0` in the full form | brands use `major`, FVL uses the UA's 4-part version |
| Product brand | `version_info::GetProductName()` under `!CHROMIUM_BRANDING` only — bundled Chromium has two brands, Chrome has three | assumes Chrome-branded; `Google Chrome` |
| `bitness` | `GetCpuBitness()`: `""` on Android (except desktop/XR form factors), `"64"` on 64-bit POSIX/Windows | Android `''`, else `64` |

`additional_brand_version` is plumbed through every entry point in that file but no caller there passes a
value, and desktop Chrome's measured list has three entries, so the three-entry model matches what was
measured — untested for builds that do pass an extra brand.

**Milestone floor.** Current `main` cannot show history. The GREASE scheme above is what current Chrome
sends; earlier milestones shipped other forms (a legacy `" Not A;Brand";v="99"` and an interim leading-
character form behind field trials), and the switch-over milestone was not pinned down. The port emulates
the current form only.

## Where it lives in szkrabok

- `packages/runtime/stealth-evasions/ua-brands.js` — `greasedBrands(major, fullVersion?)`, `chromeMajor()`,
  `chromeFullVersion()`. `greasedBrands` is injected verbatim into `playwright-core/lib/coreBundle.js` by
  `greasy-brands-patch.js` (via `toString`), so it must stay self-contained.
- `packages/runtime/greasy-brands-patch.js` — hooks `calculateUserAgentMetadata(options)` by pattern, which
  serves pages **and** service workers (`crServiceWorker.ts` calls the same function). The marker is a
  **static revision** (`REV` / `SW_REV`): a hash of the block would be unstable because the Playwright test
  runner transforms modules, so `greasedBrands.toString()` differs between the runner and the postinstall
  process. Bump the rev when the block changes; `injectGreasyBrands` replaces any older rev. Also injects
  the shared-worker UA block (`szkrabok:shared-worker-ua rev=2`).
- Postinstall order: `apply-greasy-brands.js --strip` → `apply-patches.js` → `apply-greasy-brands.js` →
  `verify-playwright-patches.js`. Markers are checked by `packages/runtime/patch-check.js` (shared with
  `doctor` and `launch()`).
- Tests: `tests/node/ua-brands.test.js` — algorithm vs real-Chrome values for 120/124/126/129/131/138
  (recalled; the one live capture is 145), full-version form, patched `_updateUserAgent` behaviour,
  injector idempotency.

**Shipped block vs the upstream series.** Same algorithm, different surface:

| | shipped (`greasy-brands-patch.js`) | upstream series |
|---|---|---|
| derivative UAs (Edge, Opera, Samsung, Yandex, WebView, HeadlessChrome) | patched with Chrome brands | left alone |
| opt-out | none | `REBROWSER_PATCHES_UA_BRANDS_FIX=0` |
| `bitness` | `64` on every platform | `''` on Android, else `64` |
| full version | UA `Chrome\/([\d.]+)` verbatim, so `Chrome/120` gives `"120"` | 4-part only, else `N.0.0.0` |

### Open: one metadata source (planned, not started)

**Problem.** szkrabok sets the UA override in three places, and each one parses the UA on its own:

| # | Where | Send | Session | Targets |
|---|-------|------|---------|---------|
| 1 | `greasy-brands-patch.js` block in `calculateUserAgentMetadata`, called from `_updateUserAgent` | `Emulation.setUserAgentOverride` | Playwright's own | every page, cross-origin iframe (one session per frame), dedicated worker and service worker |
| 2 | `withGreasedBrands` in `stealth.js` (rewrites the stealth plugin's send) | `Network.setUserAgentOverride` | playwright-extra's, one cached session per page | the page's main-frame target only |
| 3 | `applyStealthToExistingPage` in `stealth.js` | `Network.setUserAgentOverride` | a `newCDPSession` on the first page, set once, never detached | the first page's main frame only |

**How Chromium combines them** (checked against `main`, 2026-11-11). There are two rules, one per kind of
field:

- **UA string, Accept-Language and UA metadata are kept per CDP session.** `Network.setUserAgentOverride` is
  `redirect Emulation` in `Network.pdl`. When a request or the renderer reads them, every session with a
  UA set writes its value in turn, and the last session in that loop wins:
  - browser-side: `ApplyUserAgentMetadataOverrides` in `devtools_instrumentation.cc`
  - renderer-side: `InspectorEmulationAgent::ApplyUserAgentOverride` / `ApplyUserAgentMetadataOverride`

  Send order does not matter, and szkrabok cannot control the loop order.
- **A session with a UA but no metadata writes `nullopt`.** See
  `EmulationHandler::ApplyUserAgentMetadataOverrides`. When that session comes last, client hints are
  turned off.
- **Unset fields fall back to defaults.** Each session fills them from the binary's defaults (brands,
  fullVersionList, fullVersion, bitness, wow64, formFactors; see `EmulationHandler::SetUserAgentOverride`
  and blink `InspectorEmulationAgent::setUserAgentOverride`).
- **`navigator.platform` follows a different rule: it is one setting for the whole page.**
  `InspectorEmulationAgent::setUserAgentOverride` writes it with `SetNavigatorPlatformOverride`, so the
  last **send** wins. A send without `platform` clears it.
  - Playwright's send never includes `platform`, and it fires at page init, on `setUserAgent`, and on
    context reuse.
  - The plugin sends after init, so on the page `navigator.platform` is usually the plugin's `Win32` / `MacIntel`.
  - After any Playwright re-send it falls back to the host's value (`Linux x86_64` on a Linux host).
  - Cross-origin iframes only ever get Playwright's send, so they report the host value.

**Consequence.** Identical metadata from all three places is necessary, but it is not enough:

- Cross-origin iframes and workers only ever see place 1, so place 1 must be the truth.
- `navigator.platform` can only be made consistent by putting `platform` into place 1's send (step 2).

**Where they disagree today.** Read from the installed `coreBundle.js`, the plugin's
`user-agent-override/index.js` and `stealth.js`:

| Field | 1 Playwright | 2 plugin | 3 first page | Real Chrome (`user_agent_utils.cc`) |
|-------|--------------|----------|--------------|-------------------------------------|
| brands, derivative UA | binary's | plugin's own, older GREASE scheme | greased | the browser's own product brand |
| `platform`, macOS UA | `macOS` | `Mac OS X` | `Mac OS X` | `macOS` |
| `platformVersion`, macOS UA | `10_15_7` | `10_15_7` | `10_15_7` | real OS version, dotted (`15.1.0`). The UA string is frozen at `10_15_7` |
| `platformVersion`, Windows UA | `10.0` | `10.0` | `10.0` | `<UniversalApiContract major>.<minor>.0`: Windows 10 at most `10.0.0`, Windows 11 `13.0.0`–`19.0.0`. The UA string is frozen at `NT 10.0` |
| `architecture`, macOS UA | `x86` (UA says `Intel`) | `x86` | `x86` | `x86` or `arm`. The UA always says `Intel` |
| `mobile`, Android UA | `false` (szkrabok never sets `isMobile`) | `true` | `true` | `true` on a phone |
| `architecture`, Android UA | `arm` | `''` | `arm` | `''` |
| `model`, Android UA | `''` | UA token, `K` on reduced UAs | UA token | the real device model |
| UA string, Linux UA | unmasked | masked to Windows (maskLinux) | unmasked | n/a |

Place 3 also has an empty-UA trap. It falls back to `120.0.0.0` and sends `userAgent: ''`, which
Chromium rejects (`Can't specify UserAgentMetadata but no UA string`). The surrounding `try` then also skips
the rest of the first page's stealth setup. This cannot happen today, because `config.js` always supplies a
default UA.

**Decisions needed before step 1.** The values below are not in the UA string, so "what Chrome reports"
cannot be derived from it:

- **`platformVersion`.** Windows needs a contract version (Windows 11 = `13.0.0`+;
  `kHighestKnownUniversalApiContractVersion` is `19`). macOS needs a real OS version. Proposal: a config key
  with defaults of `19.0.0` for Windows and a current macOS release.
- **macOS `architecture`.** `arm` (Apple Silicon, today's majority) or `x86`. Proposal: `arm`, configurable.
- **Android `model` and `mobile`.**
  - `model` is a real device name, which a reduced UA hides. Proposal: a config key; without one,
    send `''`, not `K`.
  - `mobile` is `true` when the UA has `Mobile`.
  - Setting Playwright's `isMobile` instead would also change viewport and touch, so it is out of scope.
- **`formFactors`.** Send `["Mobile"]` / `["Desktop"]` explicitly. The default is the binary's
  `["Desktop"]`.
- **Accept-Language.** The three places use three different formats (`locale` only; plugin only in
  headless; `en-US,en;q=0.9`), and the per-session rule applies to it too. Proposal: one format, produced
  by the same function.

**Step 1: one function, every caller.**

- **Masking happens once, in `launch.js`, before anything else sees the UA.**
  - `launch.js` applies maskLinux to `effectiveUserAgent` and passes the result to the Playwright context,
    the `--user-agent` flag and `presetConfig`. Chromium only; the Firefox path is unchanged.
  - The plugin then gets an already-masked UA, so its own maskLinux does nothing.
  - The bundle cannot mask: `calculateUserAgentMetadata` returns metadata, not the UA string.
- **Add `uaMetadata(ua, opts)` to `stealth-evasions/ua-brands.js`.**
  - It must be self-contained, because the bundle block injects it via `toString` alongside
    `greasedBrands`.
  - It takes the already-masked UA, plus `opts` for the configured values from the decisions above. It
    never takes a platform argument.
  - It returns `{ metadata, unset }`. `metadata` is the whole `userAgentMetadata`: platform name as Chrome
    reports it, `platformVersion`, `architecture`, `model`, `mobile`, `formFactors`, `bitness`,
    `fullVersion` and both brand lists. `unset` lists the keys every caller must delete.
- **Content:**
  - **4-part full version**, falling back to `N.0.0.0`.
  - **Android `bitness: ''` and `architecture: ''`.**
  - **Derivative UAs** (Edge, Opera, Samsung, Yandex, WebView, HeadlessChrome) give
    `unset: ['brands', 'fullVersionList', 'fullVersion']`. Callers delete those keys instead of skipping
    the send, so every session falls back to the same binary defaults, and the plugin's own list never
    gets through.
- **No opt-out env var.** szkrabok is configured by its config file; add a config key only when someone
  asks for one.
- **How the bundle gets the configured values (open).** The block runs inside Playwright's
  `calculateUserAgentMetadata(options)`, so it cannot read szkrabok's config. Three ways were considered:
  - **Context options:** ruled out. The client→server protocol validator (`tObject` in `coreBundle.js`)
    copies only the keys in its schema.
  - **An env var:** ruled out. `pool.js` keeps several sessions, possibly with different presets, in one
    process, and `process.env` is process-wide.
  - **A process-global map keyed by the effective UA string**, filled by `launch.js` before the context
    opens and read by the block. This works because the library runs Playwright's server in the same
    process.
  - The simplest answer is fixed defaults derived from the UA, with no per-preset config at all.

  Decide before step 1.
- **Callers:**
  - Place 1's block replaces Playwright's metadata with `uaMetadata`'s.
  - Place 2 replaces the plugin's `userAgentMetadata` and keeps the plugin's `platform` for now.
  - Place 3 drops its own parser.
- **Bump `REV` to 3.** `SW_REV` stays: the shared-worker block calls `calculateUserAgentMetadata` and picks
  up the change.
- **Tests:**
  - `tests/node/ua-brands.test.js`, against `uaMetadata` and the patched bundle:
    - derivative UAs (Edge Android, WebView, `HeadlessChrome`) produce the unset list
    - Android gives `bitness ''`, `architecture ''`, `mobile true`
    - `Chrome/120` gives `120.0.0.0`; `Chrome/131.0.6778.86` is kept as is
    - a macOS UA gives `macOS` with the configured dotted version
    - a Windows UA gives the configured contract version
  - The launch-options tests: a Linux UA comes out masked, and identical, in the context options, the
    flag and `presetConfig`.
  - `tests/node/stealth-ua-guard.test.js`: a derivative UA removes the plugin's own brands.
- **Run:** node tests, `npm run test:hardening`, re-inject and verify. Then, on the host,
  `navigator.spec.js`, `rebrowser.spec.js` and `rebrowser-mcp.spec.js` after an MCP restart.
  - `navigator.spec.js` reads `getHighEntropyValues` on the page only. Add a cross-origin iframe and a
    dedicated worker read, because those see place 1 alone.
- **Release:** add lines to the 3.1.0 notes:
  - a config with a derivative UA now gets the binary's brands instead of `Google Chrome`
  - `platformVersion`, macOS `architecture` and Android `mobile`/`model` change for every user

**Step 2: one session owns the override (later, needs a host measurement).** Have place 1 alone set the
override, and stop places 2 and 3 from sending one at all. Sending a UA without metadata is not an option:
it turns hints off for whichever session comes last. Three things come first:

- **Patch `_updateUserAgent` to send `platform` (`navigator.platform`).** This is the only way to make it
  consistent: it is one page-wide setting, every Playwright send clears it, and iframes and workers never
  see the plugin's.
  - Unverified: whether `WorkerNavigator.platform` follows this override at all.
- **Send the agreed Accept-Language format.**
- **A host run must show what page 1 gets without place 3:** with places 2 and 3 removed, does page 1
  report the right UA, hints and platform from Playwright's own send alone? If yes, place 3's UA override
  is redundant. Its other evasions (hardwareConcurrency, WebGL, languages) stay.

## The upstream patch (ready, not posted)

Two commits against `rebrowser-patches` main `31b5135` (v1.1.3, 2026-11-02), `playwright-core/1.64.1` only —
their newest surface. Files:

- [`0001-Playwright-send-Chrome-s-brand-list-for-a-custom-Chr.patch`](./0001-Playwright-send-Chrome-s-brand-list-for-a-custom-Chr.patch)
  — brands. 8 files, +151 −17: `src.patch`/`lib.patch`, `tests/suites/uabrands.mjs`,
  `tests/workers/uabrands.mjs`, `tests/lib/cli.mjs`, `tests/run.mjs`, `.github/workflows/ci.yml`, README.
- [`0002-Playwright-send-fullVersionList-for-the-patched-bran.patch`](./0002-Playwright-send-fullVersionList-for-the-patched-bran.patch)
  — `fullVersionList`, `fullVersion`, `bitness`. 5 files, +102 −51; regenerates both patch files and extends
  the suite. Separate so it can be dropped without reworking the brands half.

Both target `calculateUserAgentMetadata` in `src/server/chromium/crPage.ts`. User agents whose product brand
is not Chrome's are left alone — Edge (`Edg/`, `EdgA/`, `EdgiOS/`, legacy `Edge/`), Opera (`OPR/`, `OPiOS/`),
Samsung Internet, Yandex, Android WebView (`; wv)`), `HeadlessChrome/` — because Chrome's brand list is wrong
for them. `fullVersion` comes from the UA when it carries a 4-part build, else `N.0.0.0`; `bitness` is `''`
on Android (leaving it unset falls back to the host's `64`, which is worse than useless) and `64` elsewhere.

One exception to that rationale, measured 2026-11-12: real headless Chrome 157 sends UA
`HeadlessChrome/157.0.0.0` with `Google Chrome` brands, so `HeadlessChrome/` is a Chrome product brand, not a
derivative one. Skipping it is harmless when the binary is the Chrome the UA names, and leaves the binary's
brands when the UA is overridden to another major — the pre-patch behaviour, not a regression.

Full postable text: [`20261031-upstream-text.md`](./20261031-upstream-text.md). Host runbook that
reproduces every check below: [`20261111-host-verification-recipe.md`](./20261111-host-verification-recipe.md).

## Verification

| # | Check | Command | Result |
|---|-------|---------|--------|
| 1 | Series applies to upstream main | fresh clone of `31b5135`; `git apply --check` 0001, then 0002 on top | both clean (applying both at once fails by design — 0002 edits 0001's files) |
| 2 | Their build/verify pipeline | `node release/port.mjs playwright-core 1.64.1 --regen` | `tsc --noEmit` pass; original build == npm tarball; tarball + `lib.patch` == patched build |
| 3 | Determinism | second `--regen` after `--write` | `src.patch` and `lib.patch` identical to repo |
| 4 | Their harness, new suite | `tests/run.mjs --pw-core <tgz> --pw-upstream 1.64.1 --suites uabrands --chrome chromium-1254` | 4/4 gates: 2 controls + desktop gate + Android gate |
| 5 | No interference | `--suites webdriver,leaks` on the same build | 20/20 gates |
| 6 | Bundle-level behaviour | `calculateUserAgentMetadata` called from the patched bundle | table below |
| 7 | Wider suites, both families (`detection`, `scenarios`, `smoke`) | `tests/run.mjs` with the puppeteer and playwright tarballs | 12/12, 6/6, 27/27 (the 2026-11-11 run scored 26/27; the one failure was throughput-bound, see below) |
| 8 | Non-Chromium engines | `--suites nonchromium` on firefox 1555 + webkit 2370 | 4/4 gates |
| 9 | Python wheel | `build-python.mjs 1.64.1` + `--suites python` | 8 wheels; 11/11 gates |

Bundle-level spot checks (patched 1.64.1 bundle):

| input | result |
|-------|--------|
| `Chrome/131.0.0.0` (desktop) | brands `Google Chrome/131, Chromium/131, Not_A Brand/24`; `fullVersion 131.0.0.0`; FVL `131.0.0.0`, `131.0.0.0`, `24.0.0.0`; `bitness "64"` |
| `Chrome/131.0.6778.86` | FVL carries `131.0.6778.86` |
| Android 14 UA | same brands and FVL, `bitness ""`, platform Android |
| Edge desktop / Edge Android / Edge iOS / legacy Edge / Opera desktop / Opera iOS / Samsung Internet / Yandex / Android WebView / HeadlessChrome | untouched (no `brands`, no `bitness`) |
| `REBROWSER_PATCHES_UA_BRANDS_FIX=0` | `brands`, `fullVersion`, `fullVersionList` undefined |
| no `userAgent` | `undefined` (upstream early return — the patched `ua.match` is only reached when `ua` is truthy) |

The wider run is written up in the
[host verification runbook](./20261111-host-verification-recipe.md#wider-suites-network-heavy): `detection`
12/12 (controls `DETECTED`, patched `clean`, `mode0` `DETECTED` for both families), `scenarios` 6/6,
`smoke` 27/27 on 2026-11-12. The 2026-11-11 run scored 26/27: the one failure,
`smoke/rebrowser-puppeteer/postinstall-browser`, installs `rebrowser-puppeteer` with a **cold**
`PUPPETEER_CACHE_DIR` and a 600 s npm timeout, and puppeteer 25.16.0's postinstall then downloads Chrome
156.0.8078.47 (~200 MB) plus chrome-headless-shell (~126 MB); measured throughput to
`storage.googleapis.com` that day was 139–308 KB/s, i.e. 18–40 min. On 2026-11-12 the same gate passed at
3.5 MB/s. The patch touches `playwright-core` only, so the puppeteer family is inert to it by construction —
those suites are a guard against accidental spill, not evidence about the brands fix.

## Evidence

Items 1–2 were measured with **szkrabok's own injected block**, not with this series; item 3 is the only run
of the series itself. The series and the shipped block compute the same algorithm (checked for majors 80–200
in both forms), but their surfaces differ (table above).

1. **2026-11-02, ungoogled-chromium 155.0.8059.79, context UA `Chrome/120.0.0.0`** — brands only: page brands
   become `Not_A Brand/8 Chromium/120 Google Chrome/120`, wire `Sec-CH-UA` 120, while the wire
   `Sec-CH-UA-Full-Version-List` stays `"Chromium";v="155.0.8059.79", "Not(A:Brand";v="24.0.0.0"`. Page and
   dedicated worker follow; SW brands greasy with empty FVL; shared worker stays native.
2. **2026-11-02, extended metadata** (brands + FVL + bitness) on 1.63.0: page, dedicated worker and service
   worker consistent in JS and in the headers. A shared-worker target override fixes brands/FVL/header UA
   but reverts on session detach and never changes `navigator.userAgent` — Playwright leaves a shared worker
   out of `_onAttachedToTarget` handling, and this series does not touch that.
3. **2026-11-11, Chrome for Testing 158.0.8127.18, their harness, this series**: desktop UA `Chrome/131.0.0.0`
   → `Google Chrome/131`, `Chromium/131`, `Not_A Brand/24`; FVL `131.0.0.0` / `24.0.0.0`; `bitness "64"`.
   Android UA → same list, `bitness ""`. Unpatched control and `UA_BRANDS_FIX=0` control → `Chromium/158`,
   FVL `158.0.8127.18`.
4. **2026-11-12, real Google Chrome 157.0.8103.78 stable (Linux, `.deb` extracted, no install), headed and
   headless**: UA `Chrome/157.0.0.0`; brands `Not-A.Brand/99`, `Google Chrome/157`, `Chromium/157`; FVL
   `Not-A.Brand/99.0.0.0`, `Google Chrome/157.0.8103.78`, `Chromium/157.0.8103.78`; `bitness "64"`,
   `formFactors ["Desktop"]`, `wow64 false`, `platformVersion ""`. The patched bundle fed the same UA returns
   the same brands in the same order and the same GREASE pair; only the FVL build number differs
   (`157.0.0.0` vs `157.0.8103.78`), which is risk 2. This is the first three-brand capture from a real
   Chrome channel: it confirms the ordering table, the GREASE character pair and the `{"8","99","24"}`
   version for major 157.

Sources for items 1–2: [plan](../20261031-verified-core-and-vendored-evasions-plan.md) sections
[Stock vs patched, measured](../20261031-verified-core-and-vendored-evasions-plan.md#stock-vs-patched-measured-2026-11-02-host)
and [Extended `calculateUserAgentMetadata` verified](../20261031-verified-core-and-vendored-evasions-plan.md#extended-calculateuseragentmetadata-verified-2026-11-02-host).
The raw `/tmp/greasy*/…jsonl` dumps are marked disposable and are gone; those tables are the only record.

**Limits of the evidence.** The six milestone `Sec-CH-UA` values are recalled, not captured. The only live
captures are 145 (Chrome for Testing, two brands) and 157 (real Chrome stable, three brands, item 4); the
latter confirms the three-brand ordering, the GREASE name and the GREASE version for that milestone, and
nothing about earlier ones. The suite asserts the JS API, not the wire header. Service workers go through the
same function but are not gated.

## Upstream process (why an issue, not a PR)

Checked 2026-11-11 on `rebrowser/rebrowser-patches`:

- 13 closed PRs: **10 merged, every one authored by `rebrowsernet`**; the 3 closed-unmerged are all outside
  contributors — #130 (`clanky1024`, port to puppeteer-core 25.11.0 / playwright-core 1.63.0), #56 (`regseb`,
  docs), #24 (`richardsimko`, readme). #130 was superseded by the maintainer's own automated port (#131,
  merged 2026-10-17).
- No open issues, no open PRs; nothing in the repo mentions brands, `userAgentData` or `Sec-CH-UA`.
- Maintainer stance, issue #63 (`nwebson`): passing the bot-detector's `navigatorWebdriver` test "doesn't mean
  that it will work for DataDome"; the stated real fix is their own browser build / commercial rebrowser.net.
- Their patch surface stops at `playwright-core/1.64.1` (`1.52.0`, `1.64.0-beta-…`, `1.64.1`); the drop-in
  `rebrowser-playwright-core` is `1.64.102`. Upstream Playwright is at 1.65.0, whose
  `calculateUserAgentMetadata` is unchanged but whose port needs three unrelated anchor updates **in
  szkrabok's own patch script** (see `docs/development.md` drift table).

⇒ Post the patch as an issue attachment. A PR would be closed like #130; the patch being available is what
matters, and a re-implementation by the maintainer is the likely outcome.

## Risks

1. Acceptance is unlikely on the first pass (maintainer stance above). Value is the evidence and the request.
2. `N.0.0.0` as the full version for a reduced UA is invented; real Chrome reports the real build. Measured
   2026-11-12: real Chrome 157 sends UA `Chrome/157.0.0.0` with FVL `157.0.8103.78`, so a patched browser
   claiming 157 sends `157.0.0.0` — a value no real Chrome build sends. Smaller lie than a binary build
   contradicting the brand list, not zero. Commit 2 is separable.
3. The suite asserts the JS API, not the wire header; the header claim rests on the 2026-11-02 measurements.
4. Service workers are covered by construction, not gated; shared workers keep the binary's brands and UA.
   The `nonchromium` suite (patched core driving Firefox and WebKit) passes 4/4 as of 2026-11-12.
5. Playwright sets neither `formFactors` nor `wow64`, and both fall back to the browser default: a mobile UA
   keeps `formFactors ["Desktop"]` next to `mobile: true`. Outside this series' goal; do not claim the
   surfaces fully "agree" without it.
6. Milestone values are recalled, and the emulation covers only the current GREASE scheme (see the floor
   note above). One real capture (157) is not a floor.
7. Commit 1 edits `.github/workflows/ci.yml`; in an issue attachment that may read as presumptuous — it can
   be dropped and mentioned in the text instead.
8. Target is 1.64.1 while szkrabok ships 1.65.0; porting it would need the three anchor updates in szkrabok's
   own script.

## Links

- Patch: [0001](./0001-Playwright-send-Chrome-s-brand-list-for-a-custom-Chr.patch), [0002](./0002-Playwright-send-fullVersionList-for-the-patched-bran.patch)
- Postable text: [20261031-upstream-text.md](./20261031-upstream-text.md)
- Host verification runbook: [20261111-host-verification-recipe.md](./20261111-host-verification-recipe.md)
- Audit (second pass, findings): [20261111-audit.md](./20261111-audit.md)
- Verification trail (first pass): [20261111-verification-trail.md](./20261111-verification-trail.md)
- Plan/status: [../20261031-greasy-brands-upstream-contribution-plan.md](../20261031-greasy-brands-upstream-contribution-plan.md)
