# Host verification recipe: greasy-brands upstream artifact (2026-11-11)

Run this on the host after any change to the two patch files, to the suite, or to a claim in the
[feature doc](./20261031-greasy-brands-upstream.md) / [postable text](./20261031-upstream-text.md).
It reproduces every check those documents cite, except the ones listed under
[Postponed](#postponed-big-downloads).

Cost classes: **cheap** = seconds, no meaningful download; **cached** = first run fetches upstream
(~10 s, a few tens of MB, kept in `~/.cache/rebrowser-patches`); **big** = hundreds of MB, see
[Wider suites](#wider-suites-network-heavy). Big downloads can be rate-limited with
`node scripts/throttle-proxy.js` (`RATE_BYTES_PER_SEC`, `PORT`, `ORIGIN`) and
`PLAYWRIGHT_DOWNLOAD_HOST=http://127.0.0.1:8899` for Playwright's CDN.

## Prerequisites

| Need | Value used here | Note |
|------|-----------------|------|
| Node | 24.13.1 (their tools require ≥ 22) | `release/` and `tests/` are Node ≥ 22 |
| git, npm | any recent | `git am` must preserve the commit messages |
| Chrome binary | `~/.cache/ms-playwright/chromium-1254/chrome-linux64/chrome` (CfT 158.0.8127.18) | any Chrome works; the suite wants a major far from 131 |
| Firefox/WebKit | not needed for the cheap steps | only `--suites nonchromium` wants them |
| `~/.cache/rebrowser-patches` | created by `port.mjs` | delete it to force a cold run |

Set a scratch root; nothing below writes into the szkrabok repo:

```bash
export WS=/tmp/rbp-host                 # upstream clone
export SZK=/home/jones2/mega/research/szkrabok
export CHROME=$HOME/.cache/ms-playwright/chromium-1254/chrome-linux64/chrome
export DEPS=/tmp/rbp-host-dist          # built drop-in tarballs
export OUT=/tmp/rbp-host-out            # harness results
```

## 1. Clone upstream and apply the series — cheap

```bash
rm -rf "$WS" && git clone -q --depth 1 https://github.com/rebrowser/rebrowser-patches "$WS"
cd "$WS" && git log -1 --format='%h %ad %s' --date=short
git am "$SZK"/docs/features/20261031-greasy-brands-upstream/0000*.patch   # 0001 then 0002, order matters
git log --oneline -2
```

Expected: base `31b5135 2026-11-02 Merge pull request #140 …`; two commits, authors
`Pablo Vitasso <4544017+PabloVitasso@users.noreply.github.com>`.

`git apply --check` on both files at once fails by design — 0002 edits files 0001 creates. Apply them in
order, as above.

## 2. Their release tooling unit tests — cheap

```bash
cd "$WS" && node --test 'release/test/*.test.mjs'
```

Expected: `todo 0`, `pass 4`, `fail 0`.

## 3. Regenerate and verify both patch files — cached

```bash
cd "$WS" && node release/port.mjs playwright-core 1.64.1 --regen
```

Expected, in order:

```
==> clean build (patched) / type-check (tsc --noEmit) / clean build (orig)   all pass
check: original build lib/coreBundle.js == npm tarball playwright-core@1.64.1
verify: npm tarball + lib.patch == patched lib/coreBundle.js
src.patch: …  [identical to repo]
lib.patch: …  [identical to repo]
port: playwright-core@1.64.1 OK (orig build == npm, patches verified)
```

`[identical to repo]` is the gate that the committed patch files match what the pipeline derives. If it says
`DIFFERS`, run with `--write` and re-run without it; a second `DIFFERS` on an unchanged tree means the build
is not deterministic — stop.

## 4. Build the drop-in tarballs, twice — cached

```bash
cd "$WS" && node release/build-packages.mjs --target playwright-core@1.64.1 --out "$DEPS"
node release/build-packages.mjs --target playwright-core@1.64.1 --out "$DEPS-2"
python3 -c "import json,sys; a=json.load(open('$DEPS/manifest.json')); b=json.load(open('$DEPS-2/manifest.json')); print('manifests identical:', a==b)"
```

Expected: three tarballs (`rebrowser-playwright-core-1.64.102`, `rebrowser-playwright-1.64.102`,
`rebrowser-patches-1.1.3`), and `manifests identical: True`. The manifest carries each artifact's
`sha512-…` integrity, so two independent builds matching is the reproducibility check.

## 5. The new suite — cheap (local Chrome, no browser download)

```bash
cd "$WS" && node tests/run.mjs \
  --pw-core "$DEPS/rebrowser-playwright-core-1.64.102.tgz" --pw-upstream 1.64.1 \
  --chrome "$CHROME" --suites uabrands --out "$OUT/uabrands"
```

Expected: `VERDICT: PASS (4/4 gates passed)` — two controls (unpatched, `UA_BRANDS_FIX=0`) reporting the
binary's `Chromium/158` + `158.0.8127.18`, and two gates (desktop, Android) reporting
`Google Chrome/131`, `Chromium/131`, `Not_A Brand/24` with FVL `131.0.0.0` / `24.0.0.0`; bitness `64`
desktop, `""` Android.

## 6. Regression suites against the same build — cheap

```bash
cd "$WS" && node tests/run.mjs \
  --pw-core "$DEPS/rebrowser-playwright-core-1.64.102.tgz" --pw-upstream 1.64.1 \
  --chrome "$CHROME" --suites webdriver,leaks --out "$OUT/regress"
```

Expected: `VERDICT: PASS (20/20 gates passed)`.

## 7. szkrabok side, unaffected by the series but cited in the feature doc — cheap

```bash
cd "$SZK" && node --test tests/node/ua-brands.test.js tests/node/playwright-patches.test.js
```

Expected: `pass 33`, `fail 0`.

## 8. Bundle-level probe — cheap

Confirms the derivative-UA skip and the Android bitness without a browser, straight from the patched
bundle (the patch file lives in the upstream clone, not in this docs folder):

```bash
cd /tmp && rm -rf pw164q && mkdir pw164q \
  && npm pack --silent playwright-core@1.64.1 >/dev/null \
  && tar xzf playwright-core-1.64.1.tgz -C pw164q --strip-components=1 \
  && cd pw164q && patch -p1 -s -i "$WS"/patches/playwright-core/1.64.1/lib.patch
node -e '
const fs=require("fs"), src=fs.readFileSync("lib/coreBundle.js","utf8")
const gb=src.indexOf("function greasedBrands(")
const gbEnd=src.indexOf("\n}\n", src.indexOf("for (let i = 0; i < 3; i++)", gb))+3
const ca=src.lastIndexOf("function calculateUserAgentMetadata(", gb)
const f=new Function(src.slice(ca, gbEnd)+"\nreturn {calculateUserAgentMetadata}")()
const base="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
const android="Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
const desktop=f.calculateUserAgentMetadata({userAgent:base})
const mob=f.calculateUserAgentMetadata({userAgent:android})
console.log("desktop bitness", JSON.stringify(desktop.bitness), "| android", JSON.stringify(mob.bitness))
for (const d of ["Edg/","EdgA/","EdgiOS/","Edge/18.19041","OPR/","OPiOS/","SamsungBrowser/25.0","YaBrowser/24.10","; wv)","HeadlessChrome/"]) {
  const m=f.calculateUserAgentMetadata({userAgent:base.replace("Safari/537.36", d+" Safari/537.36")})
  console.log(d.padEnd(20), m.brands ? "PATCHED (unexpected)" : "untouched")
}'
```

Expected: `desktop bitness "64" | android ""`, then ten lines of `untouched`.

## Wider suites (network-heavy)

These need downloads the cheap steps avoid. State as of 2026-11-11.

| Suite | Needs | State |
|-------|-------|-------|
| `detection,scenarios,smoke` | puppeteer family: `node release/build-packages.mjs --target puppeteer-core@25.16.0 --target playwright-core@1.64.1` (npm tarballs, tens of MB) | **run twice**: 2026-11-11 detection 12/12, scenarios 6/6, smoke 26/27; 2026-11-12 smoke 27/27 (see below) |
| `nonchromium` | firefox + webkit for the Playwright version under test: `npx --yes playwright-core@1.64.1 install firefox webkit` (~220 MB) | **run 2026-11-12**: 4/4 gates |
| `python` | `node release/build-python.mjs` + `--py-wheel`, plus a Python toolchain | **run 2026-11-12**: 11/11 gates |
| Real Chrome-channel capture (three-brand ordering, milestone floor) | Google Chrome `.deb` (~110 MB), extracted with `dpkg-deb -x` — no `sudo` needed | **run 2026-11-12**: Chrome 157.0.8103.78, three brands, matches the port for major 157 |

### The one failing gate, diagnosed (2026-11-11)

`smoke/rebrowser-puppeteer/postinstall-browser` fails on this host and is not a defect of the patch:

- the gate deliberately uses a **fresh** `PUPPETEER_CACHE_DIR` per run (`tests/suites/smoke.mjs`), so a stale
  cache cannot hide a postinstall that downloads nothing;
- `rebrowser-puppeteer@25.16.0`'s postinstall (`install.mjs` → puppeteer's `downloadBrowsers()`) downloads
  Chrome **156.0.8078.47** (~200 MB) and chrome-headless-shell 156.0.8078.47 (~126 MB);
- `npmInstall` in `tests/lib/project.mjs` uses `timeoutMs = 600000` (10 min);
- measured throughput to `storage.googleapis.com` here: 139 KB/s (24 min for the 200 MB zip, through the
  throttled proxy at a 1.2 MiB/s cap) and 308 KB/s for the 126 MB zip ⇒ 18–40 min, i.e. always past the timeout.

Proof the packaging path itself is sound: with a warm cache (`PUPPETEER_CACHE_DIR` left at
`~/.cache/puppeteer`, pre-filled with both 156.0.8078.47 builds) the identical install succeeds in 3 s:

```
$ npm install --foreground-scripts /tmp/rbp-host-dist/rebrowser-puppeteer-25.16.0.tgz
> rebrowser-puppeteer@25.16.0 postinstall
> node install.mjs
**INFO** Skipping Firefox download as instructed.
chrome (156.0.8078.47) downloaded to /home/jones2/.cache/puppeteer/chrome/linux-156.0.8078.47
chrome-headless-shell (156.0.8078.47) downloaded to /home/jones2/.cache/puppeteer/chrome-headless-shell/linux-156.0.8078.47
added 27 packages, and audited 28 packages in 3s
```

Host state left behind by this: `~/.cache/puppeteer/chrome/linux-156.0.8078.47` (403 MB, unpacked) and
`~/.cache/puppeteer/chrome-headless-shell/linux-156.0.8078.47` (274 MB, unpacked). They make any *warm-cache*
run fast but do not satisfy the gate, which insists on a cold cache.

**Resolved 2026-11-12:** the same gate passed. Throughput to `storage.googleapis.com` measured 3.5 MB/s that
day (the 2026-11-11 run measured 139–308 KB/s), so the cold-cache download fit inside the 600 s timeout.
`--suites smoke` returned `VERDICT: PASS (27/27 gates passed)` in 96.6 s. The gate is throughput-bound, not
defective; nothing in the harness or the patch changed.

## Last run (2026-11-11, host)

| Step | Result | Time |
|------|--------|------|
| 1 clone + `git am` | base `31b5135`; commits `84f2186`, `18e4e4c` | 4 s |
| 2 release unit tests | 4/4 pass | 1 s |
| 3 `port.mjs --regen` | `identical` for both patch files; tsc pass; orig build == npm; tarball + `lib.patch` == patched | 60 s (warm cache) |
| 4 `build-packages` ×2 | 3 tarballs; `manifests identical: True`; core integrity `sha512-PxC66dhgD4aBPcEiUOk6CaRlcAJSEfkMgNsXZMzzKlVPRVOlFrDD3jzK3yYMzLZ3pXcFpz+9u4+sGRhQEkvhPQ==` | 5 s each |
| 5 `uabrands` | 4/4 gates (2 controls, desktop + Android) | 9 s |
| 6 `webdriver,leaks` | 20/20 gates | 23 s |
| 7 szkrabok node tests | 33/33 pass | 2 s |
| 8 bundle probe | desktop `"64"`, Android `""`, ten derivative UAs untouched | 3 s |
| 9 | `build-packages` with the puppeteer targets | 5 tarballs; playwright-core integrity unchanged (`sha512-PxC66…`), puppeteer-core `sha512-qEi/ikiDwhNbLld…`, puppeteer `sha512-/IrQmo8o2/N7grt…` | 4 s |
| 10 | `--suites detection` (both families) | 12/12 gates: controls `DETECTED` (stack 158), patched `clean` (stack 0), `mode0` `DETECTED` | 114 s |
| 11 | `--suites scenarios` (both families) | 6/6 gates | 143 s |
| 12 | `--suites smoke` | 26/27 gates; only `rebrowser-puppeteer/postinstall-browser` fails, see above; repeated once (26/27) | 730 s + 631 s |
| 13 | `nonchromium` browser install | aborted mid-download; no result | — |

Results are written by the harness to `<out>/results.json` and `<out>/summary.txt`; the runner deletes its
own throwaway project under `~/.cache/rebrowser-patches/tests/` unless `--keep` is passed.

## Second host run (2026-11-12)

Every item the 2026-11-11 run left open was closed. Steps 1–8 were re-run first and reproduced the earlier
results (base `31b5135`, two commits, 4/4 release unit tests, `--regen` `identical` for both patch files,
`manifests identical: True`, `uabrands` 4/4, `webdriver,leaks` 20/20).

| Step | Command | Result | Time |
|------|---------|--------|------|
| 9 | `--suites nonchromium` | **4/4 gates** — firefox and webkit, control + patched, `title=Iframes frames=4 reload=Iframes` | 7 s |
| 10 | `--suites smoke` (both families) | **27/27 gates** — the 2026-11-11 failure was throughput-bound, see above | 97 s |
| 11 | `build-python.mjs 1.64.1` | 8 wheels, `rebrowser_playwright-1.64.102`, driver `1.64.0-beta-1791568591000` | 6 min |
| 12 | `--suites python` | **11/11 gates** — wheel installs and imports, 5 detection gates, 3 scenario gates | 95 s |
| 13 | real Chrome channel capture | Chrome 157.0.8103.78 stable, three brands, matches the port for major 157 | 2 min |

Notes on the two new suites:

- `nonchromium` needs firefox 1555 and webkit 2370 for `playwright-core@1.64.1`. The 2026-11-11 attempt died
  on a 30 s request timeout in Playwright's downloader at ~25 KB/s. Workaround used here: fetch the two zips
  with a resumable `curl -C - --retry 500`, serve them from a local static server, and point
  `PLAYWRIGHT_DOWNLOAD_HOST` at it. Playwright appends `/builds/<name>/<rev>/<file>.zip`, so the mirror root
  needs a `builds/` directory, not the CDN's `dbazure/download/playwright/builds/` path.
- `python` builds against the python target's own driver pin (`1.64.0-beta-1791568591000`), not against the
  1.64.1 core the series patches. The wheel therefore does **not** contain the greasy-brands change: the
  suite is coverage of the rebrowser python packaging, not evidence about this series.

### Real Chrome-channel capture (no `sudo`)

```bash
cd /tmp && curl -sSL -o chrome.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb
mkdir -p /tmp/chrome-extract && dpkg-deb -x chrome.deb /tmp/chrome-extract
/tmp/chrome-extract/opt/google/chrome/chrome --version   # Google Chrome 157.0.8103.78
```

Launch it with `executablePath` from any playwright-core, on a `http://127.0.0.1:<port>` page (secure context),
and read `navigator.userAgentData.brands` plus `getHighEntropyValues(['fullVersionList','fullVersion','bitness','platformVersion','uaFullVersion','wow64','formFactors'])`.
Headless and headed agree. Result in the feature doc's Evidence item 4.

## Still open

1. **By decision, not by work:** whether szkrabok's shipped block adopts the series' derivative-UA skip,
   opt-out, Android `bitness` and 4-part full version; and committing this doc set.
2. **Milestone floor** (audit F6): one real capture pins 157 only. Earlier milestones still rest on recalled
   values, and the port's GREASE scheme is the current one.

## Cleanup

```bash
rm -rf "$WS" "$DEPS" "$DEPS-2" "$OUT" /tmp/pw164q
# keep ~/.cache/rebrowser-patches if more runs are expected; it holds the cloned Playwright tree (~650 MB)
```

Keep the two patch files in the repo — they are the artifact. Everything else here is disposable.
