# Architecture

## Contents

- [Layer overview](#layer-overview)
- [Data flow](#data-flow)
- [File layout](#file-layout)
- [Tool ownership](#tool-ownership)
- [Runtime public API](#runtime-public-api)
- [Non-negotiable invariants](#non-negotiable-invariants)
- [launchOptions precedence](#launchoptions-precedence)
- [Session lifecycle](#session-lifecycle)
- [Pool scoping](#pool-scoping)
- [Stealth hacks](#stealth-hacks-preserve-on-upstream-updates)
- [Playwright patches](#playwright-patches-packagesruntimescriptspatch-playwrightjs)
- [Chromium resolution](#chromium-resolution)
- [Firefox engine support](#firefox-engine-support)

## Layer overview

```
packages/runtime/    @szkrabok/runtime    — browser bootstrap, stealth, pool, storage
                                            zero MCP knowledge
src/                 MCP server           — transport + tools, imports from @szkrabok/runtime
                     ./fixtures export    — versioned Playwright fixture (src/fixtures.js);
                                            CDP + standalone paths; signal write at attach time
tests/               test suites          — node:test (unit/contracts) + Playwright (integration/e2e)
```

## Data flow

```
Claude Code (LLM)
     |
     | MCP protocol (stdio)
     v
  src/index.js  (MCP server)
     |
     | @szkrabok/runtime
     v
  runtime.launch()  —  launchPersistentContext + stealth + storage
     |
     v
Persistent Browser Context (stealth + userDataDir + state.json)
     |
     v
sessions/{id}/
  profile/        Chromium native profile
  state.json      cookies + localStorage (saved on close, restored on open)
  meta.json       timestamps, config
```

## File layout

```
packages/runtime/
  index.js          Public API: launch, connect, checkBrowser, closeSession, getSession,
                    listRuntimeSessions, updateSessionMeta, deleteStoredSession,
                    resolvePreset, getPresets, closeAllSessions,
  initConfig, initConfigProvisional, finalizeConfig, getConfig, getConfigMeta,
                    mcpConnect, spawnClient
  launch.js         The one true launchPersistentContext call; launch() and connect()
  sessions.js       closeSession, getSession, listSessions helpers
  pool.js           In-memory session registry { context, page, cdpPort, pid, isClone, cloneDir, templateName, leaseHandle, ... }
  config.js         Config discovery: initConfigProvisional(), finalizeConfig(roots), initConfig(roots) [compat],
                    getConfig({allowProvisional?}), getConfigMeta(), resolvePreset(), getPresets(), findChromiumPath()
  stealth.js        enhanceWithStealth, applyStealthToExistingPage
  stealth-evasions/
    ua-brands.js    greasedBrands (Chromium UA-CH GREASE brand list), chromeMajor
  storage.js        Profile dirs, state.json save/restore;
                    FD lease (acquireLease, leaseFree); iterative BFS cloneDir;
                    rmWithRetry; time-gated cleanupClones (60 s cooldown)
  logger.js         Logging helpers
  greasy-brands-patch.js  szkrabok's own core patch: injectGreasyBrands / stripGreasyBrands, GREASY_BRANDS_MARKER
                    (block in calculateUserAgentMetadata, marker = static rev)
  patch-check.js    REBROWSER_PATCH_MARKERS + GREASY_BRANDS_MARKER = PATCH_MARKERS, missingPatchMarkers,
                    patchProblem, playwrightCoreRoot
  scripts/
    patch-playwright.js  rebrowser patch script — used to regenerate patches/ on version upgrade

  mcp-client/
    mcp-tools.js      GENERATED — mcpConnect() handle factory + JSDoc types
    runtime/
      transport.js    spawnClient({ args, env }) — stdio process lifecycle; trusted defaults --allow-node-code --allow-private-net
      invoker.js      createCallInvoker() — serialization, closed guard
      logger.js       createLogger() — JSONL formatter
    adapters/
      szkrabok-session.js  szkrabok session adapter
    codegen/
      generate-mcp-tools.mjs  entry — spawns server, writes mcp-tools.js
      render-tools.js          pure: (tools[]) -> file content string
      schema-to-jsdoc.js       pure: (inputSchema) -> JSDoc type strings

src/
  index.js          MCP entry point, stdio transport; routes non-'--' first args to CLI (Commander handles unknown commands)
                    Always writes fatal startup errors to ~/.cache/szkrabok/startup.log
  config.js         Re-exports initConfig/initConfigProvisional/finalizeConfig/getConfig/getConfigMeta from @szkrabok/runtime; DEFAULT_TIMEOUT constant
  flags.js          Server capability flags: parseFlags(argv), capabilities(flags), setFlags/getFlags/getCapabilities
  attach-signal.js  writeAttachSignal(path) — best-effort atomic tmp→rename, fail-fast, no-op on falsy
  fixtures.js       @pablovitasso/szkrabok/fixtures export — resolveConfig, session/browser/page fixtures
                    with ownsBrowser; signal written at CDP attach time; context not overridden (Playwright scope conflict)
  cli/
    index.js        CLI program setup, version (read from package.json), parseAsync
    commands/
      init.js
      session.js
      open.js
      endpoint.js
      doctor.js       — szkrabok doctor: checks node, playwright-core, patch, browser resolution chain, imports
                         Subcommands: detect [--write-config], install [--force]
    lib/
      browser-actions.js  — shared runDetect() / runInstall() / writeExecPath() used by doctor subcommands

  utils/
    logger.js             log() — structured JSONL output
    errors.js             SessionNotFoundError, SessionExistsError, ValidationError, wrapError
    platform.js           platformCacheDir() — OS-aware cache path
    paths.js              confinePath(root, input, { mustExist }), overlaps() — path confinement
    validate.js           assertSessionName(name, { kind })
    url-guard.js          blockedReason(url, { allowPrivateNet }), assertNavigable() — pure URL classifier
    lock.js               acquireLock/releaseLock/withLock — blocking file lock, cross-process safe,
                          stale-TTL cleanup, Windows-safe filename sanitizer

  tools/
    registry.js           All tool definitions: name, handler, schema; every call passes guardToolCall()
    policy.js             guardToolCall() capability gates + input validation; availabilityNote()
    nav_guard.js          assertToolUrl(), installNavGuard() (route/WebSocket block, main-frame watcher), assertReadable()
    run_test_args.js      buildTestEnv(), buildTestArgv(), assertReportName() — pure test-child builders
    szkrabok_session.js   session_manage (open/close/list/delete/endpoint)
    szkrabok_browser.js   browser_run (page sandbox / Node form), browser_run_test
    session_run_test.js   session_run_test — composite: open session → navigate → run_test → post-policy
    workflow.js           browser_scrape
    scaffold.js           scaffold_init

config/                   Playwright config modules (TypeScript, pure functions)
  env.ts                  Single process.env reader
  paths.ts                Single filesystem authority
  toml.ts                 loadToml() — loads + deep-merges base and local TOML
  preset.ts               resolvePreset() — for playwright.config.js use only
  session.ts              resolveSession() — session paths from env + paths
  browser.ts              resolveExecutable() — finds bundled or system Chromium
  projects.ts             integration, e2e project definitions

patches/
  playwright-core+<ver>.patch  committed diff applied by patch-package on npm install

scripts/
  apply-greasy-brands.js       postinstall — greasy-brands block (--strip before patch-package, inject after)
  apply-patches.js             postinstall — rebrowser patches via patch-package
  verify-playwright-patches.js postinstall verifier — checks all 5 patch markers, exits 1 on failure

playwright.config.js      Root config — pure composition, no logic

szkrabok.config.toml          Browser identity presets — repo defaults (committed, scaffolded)
szkrabok.config.local.toml    Machine-specific overrides (gitignored, scaffolded)

tests/
  node/               node:test specs — no browser
    basic.test.js              public API smoke tests
    schema.test.js             tool schema validation
    contracts.test.js          architecture invariant checks (static analysis)
    playwright-patches.test.js verifies all 5 playwright-core patch markers are present
    ua-brands.test.js          greasedBrands vs real Chrome Sec-CH-UA; Playwright's _updateUserAgent from the bundle; inject/strip
    session_run_test.test.js   session_run_test — 21 unit tests (EX-1); injected deps, no browser
    runtime/
      unit.test.js           config, storage, stealth without MCP
      integration.test.js    session persistence across two launches

  playwright/
    integration/      Playwright, MCP over stdio, headless
      fixtures.js     spawnClient() + openSession() with headless:true default
      session.spec.js
      stealth.spec.js
      tools.spec.js
      interop.spec.js
      config-mcp-roots.spec.js
      session_run_test.spec.js  session_run_test — 3 integration tests (EX-2); real browser + subprocess

    e2e/              Playwright, live external sites, headed browser
      fixtures.js           Path A: connect(CDP); Path B: launch({profile:'dev'})
      setup.js / teardown.js
      noop.spec.js          minimal noop — inner spec used by session_run_test integration tests
      rebrowser.spec.js     bot-detector.rebrowser.net — 9/10 passing (headed only)
      rebrowser-mcp.spec.js same via MCP client
      intoli.spec.js        bot.sannysoft.com — 10 Intoli + 20 fp-collect checks
      navigator.spec.js     whatismybrowser.com navigator props

```

## Tool ownership

**Szkrabok** tools (6 total):
`session_manage` `session_run_test` `browser_scrape` `browser_run` `browser_run_test` `scaffold_init`

**@playwright/mcp** (separate MCP server - install alongside szkrabok):
`browser.{snapshot,click,type,navigate,navigate_back,close,drag,hover,evaluate,select_option,fill_form,press_key,take_screenshot,wait_for,resize,tabs,console_messages,network_requests,file_upload,handle_dialog,run_code,...}`

The two servers share a browser via CDP. Use `session_manage { "action": "endpoint" }` to get the `wsEndpoint`, then pass it to playwright-mcp via `--cdp-endpoint`.

## Runtime public API

```js
import {
  launch,                 // start a new browser session (template path)
  launchClone,            // launch an ephemeral clone of a template session
  connect,                // connect to an already-running session via CDP endpoint
  checkBrowser,           // assert a usable browser exists; throws with install instructions if not
  closeSession,           // close and save a session
  destroyClone,           // close and destroy a clone session
  getSession,             // get session handle from pool (throws if not open)
  listRuntimeSessions,    // list all open sessions
  updateSessionMeta,      // update session metadata
  deleteStoredSession,    // delete persisted session storage
  closeAllSessions,       // close all open sessions
  initConfig,             // one-shot init → final (tests, CLI); backward compat
  initConfigProvisional,  // server startup — provisional phase (before MCP roots arrive)
  finalizeConfig,         // server — promote to final phase (call in oninitialized)
  getConfig,              // returns final config; throws CONFIG_NOT_FINAL if provisional
                          // getConfig({ allowProvisional: true }) opts in to provisional reads
  getConfigMeta,          // returns { phase, source, previousSource, searched, loadedAt }
  resolvePreset,          // resolve a named preset from config
  getPresets,             // returns array of available preset names
  ConfigNotInitializedError, ConfigNotFinalError,
  EngineNotSupportedError, // thrown when a Chromium-only tool is called with Firefox engine
} from '@szkrabok/runtime';
```

`launch()` signature:

```js
launch({
  profile?:  string,   // session name / profile dir key
  preset?:   string,   // TOML preset name (default: 'default')
  stealth?:  boolean,  // overrides TOML stealth setting
  headless?: boolean,  // overrides TOML + env
  userAgent?: string,  // custom UA string
  viewport?:  { width, height },
  locale?:    string,  // BCP 47 locale
  timezone?:  string,  // IANA timezone
  reuse?:    boolean,  // default: true — return existing if same profile already open
}) => Promise<{ browser, context, cdpEndpoint, close() }>
```

`launchClone()` signature:

```js
launchClone({
  profile?: string,   // template session name (required)
  ...launchOpts       // same stealth/viewport/userAgent options as launch()
}) => Promise<{ browser, context, cdpEndpoint, cloneId, close() }>
```

Do NOT import runtime internals (`stealth`, `storage`, `pool`, `config`) directly.

## Non-negotiable invariants

1. Only `packages/runtime/launch.js` calls `launchPersistentContext`
2. Stealth runs only during `runtime.launch()` - never conditionally, never elsewhere
3. Profile resolution happens only in runtime
4. MCP tools never import stealth, config internals, or storage directly
5. `tests/playwright/e2e/fixtures.js` never imports stealth or uses internal modules directly - only public API
6. `browser_run_test` subprocess connects via `connectOverCDP` - it never calls `launch*()`
7. Browser PID is captured once at launch via `tryBrowserPid()` and stored in the pool entry - not re-read at close time
8. `src/fixtures.js` reads `process.env` only for the defaults of its runner-channel options (`SZKRABOK_CDP_ENDPOINT`, `SZKRABOK_ATTACH_SIGNAL`, `SESSIONMODE`) and `DEBUG`; other env->option bridging is the consumer's `playwright.config.js` responsibility
9. `writeAttachSignal` is written at CDP attach time (before `await use(session)`), not at teardown

Enforced by ESLint boundary rules in `eslint.config.js` and `tests/node/contracts.test.js`.

### Hardening invariants (MCP server mode)

Tool arguments are hostile; see [the hardening proposal](./features/20261024-claude-docker-hardening-proposal.md).
Enforced by `tests/node/hardening/` and `tests/playwright/integration/nav-guard.spec.js`.

10. Capabilities come from server argv only (`src/flags.js`) — never from tool arguments, toml, or env. Invalid flags refuse startup.
11. Every tool call passes `guardToolCall()` (`src/tools/policy.js`) before its handler: capability gate, session-name rule, `_`-prefixed launch options stripped.
12. Every tool-supplied path goes through `confinePath()` and only the returned absolute path is used. Tool writes stay under `<work-root>/sessions` and `<work-root>/reports`; nothing writes into the spec root.
13. The test child's env is built only by `buildTestEnv()` (fixed keys last) and its argv only by `buildTestArgv()` (no caller string in option position).
14. Every tool-driven navigation passes `assertToolUrl()`; every session gets `installNavGuard()`; page content is returned only after `assertReadable()`. Never add `--remote-allow-origins`; never relay the CDP port. The private-address block matches literal addresses only; it is defence in depth, not a network boundary (DNS rebinding passes). The planned boundary is an egress proxy that checks the resolved IP (companion proposal, section 6); never claim more in docs or tool descriptions.
15. Server-mode config discovery reads MCP roots and cwd toml only with `--trust-project-config` (skipped files are reported as `ignored`, never parsed), and never reads `.env`.
16. All argument validation runs before any session lookup, launch, mkdir, or spawn.

## launchOptions precedence

```
launchOptions  >  savedConfig (last used)  >  TOML preset  >  TOML defaults  >  hardcoded defaults
```

- **`launchOptions`** - explicit per-call values from `session_manage (open)` or `mcpConnect`
- **`savedConfig`** - resolved config saved to `meta.json` on previous launch; provides "resume with same settings" when no explicit args given
- **`TOML preset`** - named preset from `szkrabok.config.toml` / `szkrabok.config.local.toml`
- **`TOML defaults`** - `[default]` section values
- **`hardcoded defaults`** - fallbacks in `packages/runtime/launch.js`

**Rules:**
- Passing an explicit `preset` bypasses `savedConfig` for preset-derived fields (userAgent, viewport, locale, timezone) - starts fresh from the preset
- `preset` is mutually exclusive with `userAgent`, `viewport`, `locale`, `timezone` - passing both throws
- `headless` and `stealth` are always allowed alongside either
- `executablePath` is TOML-only - not accepted in `launchOptions`

## Session lifecycle

### Template session

```
session_manage { action: open, sessionName: id }
  -> runtime.launch({ profile: id })
  -> load sessions/{id}/profile/ as userDataDir
  -> launchPersistentContext(userDataDir, { cdpPort: 0 })
  -> poll DevToolsActivePort for bound port
  -> apply stealth (enhanceWithStealth + applyStealthToExistingPage)
  -> restore state.json: addCookies() + single-page localStorage restore
  -> store handle in pool (pid captured at launch time)

session_manage { action: close, sessionName: id }
  -> context.storageState() -> save to state.json
  -> update meta.json -> context.close() -> waitForExit(pid) -> remove from pool
  -> profile dir persisted automatically (userDataDir)
```

### Clone session

```
session_manage { action: open, sessionName: id, launchOptions: { isClone: true } }
  -> runtime.launchClone({ profile: id })
  -> acquire FD lease on staging dir
  -> iterative BFS copy to $TMPDIR/szkrabok-clone-{id} (skip PURGEABLE_DIRS)
  -> atomic rename to final path (cross-device: cp + rm fallback)
  -> launchPersistentContext(cloneDir, { cdpPort: 0 })
  -> poll DevToolsActivePort for bound port
  -> store handle in pool (pid captured at launch time)
  -> return generated cloneId

session_manage { action: close, sessionName: cloneId }
  -> context.close() -> waitForExit(pid) -> remove from pool
  -> rmWithRetry(cloneDir) -> lease.close()
  -> NO state saved
```

### browser_run_test

```
browser_run_test(id, files?, grep?, params?, workers?, signalAttach?, reportFile?)
  -> capability: off → CAPABILITY_DISABLED; confined (--spec-root) | unconfined (--allow-node-code)
  -> resolve paths: confined → config/files via confinePath(specRoot), artifacts in
     <work-root>/reports/<id>/, --output there, --update-snapshots=none;
     unconfined → relative to the work root
  -> validate params (buildTestEnv) and argv (buildTestArgv) — before any lookup
  -> getSession(id) — throws if not open
  -> env = scrubbed process.env (incl. inherited SZKRABOK_PARAM_*) →
     params as SZKRABOK_PARAM_<KEY> → fixed keys:
     SZKRABOK_CDP_ENDPOINT, PLAYWRIGHT_JSON_OUTPUT_NAME
     (reportFile name if given, else reports/<id>/last-run.json),
     SZKRABOK_ATTACH_SIGNAL if signalAttach, FORCE_COLOR, SZKRABOK_SESSION
  -> spawn: <cwd>/node_modules/.bin/playwright (else npx --no-install playwright)
     test --config <abs> [--output <dir>] [--update-snapshots=none] --reporter list,json
     [--project] [--workers] [--grep=<v>] [abs files]
  -> subprocess fixture connects via connectOverCDP (no launch)
  -> subprocess fixture writes SZKRABOK_ATTACH_SIGNAL file at CDP attach time (before tests run)
  -> if signalAttach: await waitForAttach(signalFile) — resolves immediately (file already written)
  -> parse JSON report, decode base64 result attachments
  -> return { passed, failed, tests: [{title, status, result}], reportFile }
```

### session_run_test

```
session_run_test({ session, test, postPolicy })
  [per-name withLock acquired]
  -> validate: url required if navigation.policy !== "never"
  -> resolve session:
       clone mode:  if template open → templateConflict policy (fail / close-first / clone-from-live)
                    else → sessionOpen({ isClone: true }) → runtimeName
       template mode: sessionOpen(name) → runtimeName = logicalName
  -> navigation barrier (if policy !== "never"):
       "always"  → page.goto(url, { waitUntil: "networkidle" })
       "ifBlank" → goto only if page.url() === "about:blank"
  -> browser_run_test(runtimeName, { workers:1, signalAttach:true, ...test })
  [withLock held until browser_run_test returns]
  -> post-policy:
       "destroy" → sessionClose (clone destroyed; no state saved)
       "save"    → sessionClose (template saved)
       "keep"    → verify session still open; error if not and recreateCloneOnKeep:false
  -> return { session: { logicalName, runtimeName, mode }, test: { ... } }
  [error paths return { error, phase: "session"|"test"|"postPolicy" }]
```

## Pool scoping

Pool is process-scoped - not global. Each process has its own pool. CDP endpoint is the cross-process identity.

- CLI `szkrabok open` holds a pool entry in its own process
- MCP server holds pool entries in its process
- A `browser_run_test` subprocess has no pool - it connects via `SZKRABOK_CDP_ENDPOINT`

## CLI (`szkrabok`) and MCP Tools - Shared Handlers

`szkrabok` calls the same handler functions as the MCP tools (`szkrabok_session.js`). There is one code path for session operations - fixes and changes apply to both interfaces automatically.

CLI-only operations (no MCP equivalent):
- `szkrabok open` - human-facing browser launch, holds process alive
- `szkrabok session inspect` - raw cookie/localStorage dump from `state.json`
- `szkrabok endpoint` - prints CDP/WS endpoints to stdout
- `szkrabok doctor detect [--write-config]` - show all browser candidates; pin a path to config
- `szkrabok doctor install [--force]` - install Playwright Chromium (idempotent, `--force` to re-download)

## Stealth hacks (preserve on upstream updates)

- **`Network.setUserAgentOverride`** is target-scoped - persists across navigations.
- **`page.addInitScript()`** is the correct API for init scripts - fires before page JS on every navigation.
- All property overrides must target **`Navigator.prototype`**, not the `navigator` instance.
- Rebrowser score: **9/10**. Permanent failure: `mainWorldExecution` (requires [rebrowser-patches](https://github.com/rebrowser/rebrowser-patches) binary patching - see [rebrowser-patches-research.md](./rebrowser-patches-research.md)). `exposeFunctionLeak` passes since the host run of 2026-10-24.

## Playwright patches (`patches/playwright-core+<version>.patch`)

playwright-core is pinned to an exact version and gets two independent patches on `npm install`, via the postinstall chain:

```
scripts/apply-greasy-brands.js --strip  →  scripts/apply-patches.js  →  scripts/apply-greasy-brands.js  →  scripts/verify-playwright-patches.js
```

- **rebrowser patches** — the committed diff in `patches/`, applied by patch-package. To be replaced by a rebrowser drop-in core; then `apply-patches.js` goes.
- **greasy brands** — szkrabok's own: `packages/runtime/greasy-brands-patch.js` injects a block into `calculateUserAgentMetadata()`, which builds the metadata of every `Emulation.setUserAgentOverride` (pages, Playwright's own re-sends, service workers). Pattern-based, so it works on stock, patched and drop-in cores (checked on stock 1.63.0, rebrowser-patched 1.63.0 and 1.65.0, `rebrowser-playwright-core@1.64.101`). Its marker is a static revision (`REV`/`SW_REV`) — a hash would be unstable, because the Playwright test runner transforms modules — so a block of another rev reads as unpatched and is replaced on the next install. It is stripped before patch-package runs, because patch-package hunks are line-position based.

`apply-patches.js` locates `playwright-core` and `patch-package` via Node's module resolution (works for hoisted, nested, and npx installs), then invokes `patch-package --patch-dir <path>`. It writes a minimal temporary `package.json` to `targetRoot` before invoking patch-package when none exists (bare temp dirs, npx), and removes it afterwards - patch-package requires a `package.json` to locate its app root.

`verify-playwright-patches.js` checks all 5 patch markers in `lib/coreBundle.js` and exits 1 (hard failure) if any are missing - the postinstall chain screams loudly rather than silently leaving the browser unpatched.

The postinstall does not run when install scripts are skipped (`npm --ignore-scripts`, pnpm 10 without an approved build, Bun without `trustedDependencies`). Two runtime checks cover that: `szkrabok doctor` warns, and `launch()` / `launchClone()` log one warning per process (Chromium only) naming the fix. Both use the marker list in `packages/runtime/patch-check.js`, shared with the verifier and `tests/node/playwright-patches.test.js`.

Since playwright-core 1.60.0 all server source is compiled into a single `lib/coreBundle.js` (esbuild). The 5 detection markers:

| File | Marker |
|---|---|
| `lib/coreBundle.js` | `__re__emitExecutionContext` |
| `lib/coreBundle.js` | `getExecutionContext` |
| `lib/coreBundle.js` | `var __pwUs = class` |
| `lib/coreBundle.js` | `REBROWSER_PATCHES_RUNTIME_FIX_MODE` |
| `lib/coreBundle.js` | `szkrabok:greasy-brands rev=<hash>` (`GREASY_BRANDS_MARKER`) |

Use `szkrabok doctor` to verify patch status at any time (it reads the markers in `lib/coreBundle.js`). For upgrading playwright-core to a new version, see [docs/development.md - Upgrading playwright-core](./development.md#upgrading-playwright-core). The patch script used to generate a new rebrowser diff lives in `packages/runtime/scripts/patch-playwright.js`; the greasy-brands patch needs no per-version work.

## Config discovery

Config has two lifecycle phases: **provisional** (before MCP roots arrive) and **final** (after).

`getConfig()` throws `CONFIG_NOT_FINAL` in the provisional phase. Pass `{ allowProvisional: true }` only for code explicitly designed to tolerate provisional config (e.g. logger).

Discovery priority (first match wins):

```
0. explicitConfigPath arg   → absolute path passed by CLI --config flag (no env write)
1. SZKRABOK_CONFIG env var  → absolute path to a .toml file
2. SZKRABOK_ROOT env var    → walk-up within that root (bounded)
3. MCP roots                → for each root: walk-up within that root (bounded, first hit wins)  [server: --trust-project-config]
4. process.cwd()            → exact dir only, no walk-up                                         [server: --trust-project-config]
5. ~/.config/szkrabok/config.toml
6. empty defaults
```

`src/server.js` passes `skipProjectConfig: !trustProjectConfig`: MCP roots and
the server's cwd are below the trust boundary unless the operator opts in (a
config can name an executable). Skipped steps still appear in `searched` with
`ignored: true` (existence check only, never parsed) and are collected in
`configMeta.ignored`, which the server logs and `BROWSER_NOT_FOUND` names in its
hint. `.env` is loaded only in CLI mode (`src/index.js`).

Walk-up: at each dir load `szkrabok.config.toml` then merge `szkrabok.config.local.toml` on top. Stop when a config is found or the boundary root is reached. Config objects are frozen on creation.

**Server lifecycle** (`src/server.js`):
1. `initConfigProvisional({ explicitConfigPath, skipProjectConfig })` on startup — provisional phase
2. `finalizeConfig(rootPaths, { explicitConfigPath, skipProjectConfig })` in `server.oninitialized` — always called, promotes to final; warns when a project config was ignored

**Tests and CLI**: use `initConfig(roots)` — one-shot, sets phase to final directly.

## Chromium resolution

Strict precedence (first valid candidate wins):

1. `CHROMIUM_PATH` env var - explicit override, highest priority
2. `getConfig().executablePath` - `executablePath` in `szkrabok.config.toml`
3. `chrome-launcher` - `Launcher.getInstallations()` finds system Chrome, Chromium, Brave, Edge across all standard install locations on Linux/macOS/Windows. `isFunctionalBrowser(path)` probe filters stub/broken paths before selection
4. Playwright bundled binary - `chromium.executablePath()` from the playwright package

`checkBrowser()` in `packages/runtime/launch.js` runs the full resolution chain via `resolveChromium()` (from `packages/runtime/resolve.js`). Each candidate is validated: exists, is a file, is executable. If none passes, `checkBrowser()` throws `BrowserNotFoundError`.

If no browser is found, `launch()` throws `BrowserNotFoundError`. Its `toJSON()` (called by `wrapError()` in MCP error paths) emits structured JSON:

```json
{
  "code": "BROWSER_NOT_FOUND",
  "message": "browser executable not found",
  "hint": "run szkrabok doctor install to install a bundled browser",
  "context": {
    "config": { "source": "none" },
    "failureSource": "playwrightBundled",
    "attempted": {
      "CHROMIUM_PATH": "not set",
      "executablePath": "not set",
      "system": "not found",
      "playwrightBundled": "not found"
    }
  }
}
```

`hint` targets the highest-precedence failing source (`CHROMIUM_PATH > executablePath > system > playwrightBundled`). `restartNeeded: true` is emitted (and only emitted) when `config.fileModifiedAt > config.loadedAt` and a user-provided source is failing — provably stale server state. `candidates[]` (full per-source detail for `szkrabok doctor`) is on the instance but not in `toJSON()` output.

To inspect what is installed on your system:
```bash
szkrabok doctor detect              # shows full chain with pass/fail/skip/absent status
szkrabok doctor detect --write-config  # detect + pin the path to ~/.config/szkrabok/config.toml
```

## Chromium sandbox

`chromiumSandbox` is `true` by default: Playwright adds
`--no-sandbox` unless it is true, and a browser without its sandbox
lets a renderer exploit run with the user's rights. Turn it off only
where the environment is already the sandbox — a container with
seccomp and dropped caps, where Chromium cannot build its own:

```toml
[browser]
chromium_sandbox = false
```

Config-only, whole-server, restart-required, like `engine`.
Firefox ignores the key.

Playwright's bundled Chromium ships no SUID sandbox helper, so on a host that
restricts unprivileged user namespaces (Ubuntu 23.10+ with
`kernel.apparmor_restrict_unprivileged_userns=1`) a sandboxed launch aborts with
Chromium's own `Chromium sandboxing failed!`. That is fail-closed by design: the
launch error is augmented with the opt-out above (`applySandboxHint` in
`packages/runtime/launch.js`), so the fix is in the message rather than in a
silent fallback. The hint prints the resolved user config path
(`userConfigDir()`: XDG on Linux/macOS, `%APPDATA%` on Windows) and keeps the
Ubuntu-specific sentence to Linux builds.

Measured on Ubuntu 24.04 with `apparmor_restrict_unprivileged_userns=1`
(2026-11-03), flatpak Chromium 155 as the resolved browser: with the default the
launch succeeds and `chrome://sandbox` reports "You are adequately sandboxed"
(flatpak layer 1); with `chromium_sandbox = false` the same page reports "You are
NOT adequately sandboxed". Playwright's bundled Chromium cannot start at all on
that host with the sandbox on — it is the case the hint exists for.

## Firefox engine support

Set `[browser] engine = "firefox"` in `szkrabok.config.toml` to use Firefox. An `executable_path` is strongly recommended — see Firefox resolution below.

**Config-only, whole-server, restart-required.** There is no `engine` field on
`session_manage open`'s `launchOptions` — `browserEngine` is read once from
`getConfig()` at server startup (config is frozen on load) and applies to every
session the server opens. Switching engines means editing config and restarting the
MCP server, not passing a different option per call.

```toml
[browser]
engine = "firefox"
executable_path = "/path/to/firefox"
```

**What works with Firefox:**
- `session_manage open` — launches a persistent Firefox context (no CDP port)
- `session_manage close` — closes and cleans up the session
- `session_manage list` — reports `browserEngine: "firefox"` per session
- `browser_run` — evaluates code/file against `session.page`; no CDP needed
- `browser_scrape` — page.evaluate scrape; no CDP needed

**What requires Chromium (throws `ENGINE_NOT_SUPPORTED`):**
- `session_manage endpoint` — requires a CDP WebSocket endpoint; Firefox has none
- `browser_run_test` — requires `connectOverCDP`; not available for Firefox
- `session_run_test` — calls `browser_run_test` internally; fails the same way

**Stealth:** the JS-level stealth shims (`playwright-extra` + stealth plugin, CDP
anti-bot patches) are a no-op for Firefox — they only apply to Chromium. Evasion for
Firefox comes entirely from the binary itself. `session_manage open`'s `stealth` option
has no effect when `engine = "firefox"`.

**What "stealth works" means here:** szkrabok's own test suite
(`tests/node/runtime/firefox-live.test.js`) confirms exactly one signal —
`navigator.webdriver` is not `true` on `invisible_playwright`'s patched Firefox, versus
`=== true` on stock Playwright Firefox. It does not independently verify
`invisible_playwright`'s broader fingerprint/detection-evasion claims (those are
upstream's own numbers). See
[docs/features/20260526-firefox-engine-support-done.md](./features/20260526-firefox-engine-support-done.md)
for the full picture.

**Headless note:** `headless: true` with Firefox uses a detectable rendering path. For stealth use, set `headless: false` and provide a `DISPLAY` (e.g. Xvfb on Linux).

### Firefox resolution

`resolveFirefox()` in `packages/runtime/resolve.js` uses this priority chain (first valid candidate wins):

```
0. config executablePath       — explicit user intent (highest priority)
1. INVISIBLE_PLAYWRIGHT_BINARY — env var override
2. invisible_playwright cache  — ~/.cache/invisible-playwright/firefox-<N>* (highest-numbered N wins)
3. system firefox              — which firefox
```

`invisible_playwright` Firefox is preferred over system Firefox because system Firefox on Linux typically runs in a sandbox (CLONE_NEWPID) that is denied in restricted environments.

Cache dir names are `firefox-<N>` (older invisible_playwright releases) or
`firefox-<N>_<version>_<build>` (invisible_playwright >=0.5.0). Sorting is numeric on
`N`, not lexicographic — `firefox-18` must win over `firefox-7` even though `"1" < "7"`
as strings. See [docs/development.md — Refreshing Firefox binaries](./development.md#refreshing-firefox-binaries-after-a-playwright-core-upgrade)
for when this cache needs a manual refresh.

### Pool entries for Firefox

Firefox pool entries have `cdpPort: null` and `cdpEndpoint: undefined`. Calling `getSession(id).cdpEndpoint` on a Firefox session returns `undefined` — callers must guard with `browserEngine`.

`EngineNotSupportedError` (code: `ENGINE_NOT_SUPPORTED`) is exported from `packages/runtime/errors.js` and re-exported from the public runtime API.
