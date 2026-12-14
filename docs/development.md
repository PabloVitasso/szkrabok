# Development

## Contents

- [Adding a new MCP tool](#adding-a-new-mcp-tool)
- [CLI](#cli)
- [Release workflow](#release-workflow)
- [Upgrading playwright-core](#upgrading-playwright-core)
- [Refreshing Firefox binaries after a playwright-core upgrade](#refreshing-firefox-binaries-after-a-playwright-core-upgrade)
- [Consumer projects](#consumer-projects)
- [Config modules](#config-modules-config)
- [Claude Code pitfalls](#claude-code-pitfalls)

## Adding a new MCP tool

1. Add handler to the appropriate file in `src/tools/` (or create a new one)
2. Register it in `src/tools/registry.js` - name, handler, schema
3. Regenerate the client: `npm run codegen:mcp`
4. Commit the updated `packages/runtime/mcp-client/mcp-tools.js`
5. Run `npm run test:contracts` and `npm run test:playwright`

## CLI

`szkrabok` is both the MCP server and the CLI - a single binary. Invoked with no arguments it starts the MCP server (stdio). Invoked with a subcommand it runs the CLI.

```
szkrabok                        # MCP server (used by Claude)
szkrabok session list           # CLI
szkrabok open <profile>         # CLI
```

**Design rule:** CLI commands call the same handler functions as the MCP tools. They never re-implement session logic. When adding a new MCP tool handler that makes sense as a CLI command, add a file to `src/cli/commands/` and register it in `src/cli/index.js`.

CLI-only operations (no MCP equivalent):
- `szkrabok open` - human-facing browser launch
- `szkrabok session inspect` - raw cookie/localStorage dump
- `szkrabok endpoint` - print endpoints to stdout
- `szkrabok doctor` - checks node version, playwright-core installed + patched, browser resolution chain, server imports, startup log path; also prints the correct dev MCP config snippet (see below)
- `szkrabok doctor detect [--write-config]` - runs the full resolution chain, shows all candidates with pass/fail/skip/absent status, prints resolved path; `--write-config` pins the discovered path to `~/.config/szkrabok/config.toml`
- `szkrabok doctor install [--force]` - installs Playwright-managed Chromium (idempotent: skips if browser already found via any source; `--force` bypasses this guard to force re-download)
- `CHROMIUM_PATH` env var - set to any system Chrome path to skip Playwright-managed Chromium (highest resolution priority)

**Adding a new CLI command:**
1. Create `src/cli/commands/<name>.js` - export `register(program, ctx)`
2. Import and call `register` in `src/cli/index.js`
3. Add the command name to `CLI_COMMANDS` in `src/index.js`

## MCP config for developing szkrabok

End users add szkrabok via `npx`:
```json
{
  "szkrabok": {
    "type": "stdio",
    "command": "npx",
    "args": ["-y", "@pablovitasso/szkrabok"],
    "env": {}
  }
}
```

When developing szkrabok itself, choose between two configs:

**Config A - local source** (source changes take effect on MCP restart, no publish needed):

Add a project-local entry that overrides the user-level config for this repo only:

```bash
claude mcp add szkrabok -s local -- node /absolute/path/to/szkrabok/src/index.js
```

**Config B - published registry** (stable, matches what consumers get):

`npx` must run from a directory **outside** the szkrabok repo tree. If run from inside, Node's module resolution walks up past `node_modules` in the repo and finds the repo's own copies of playwright-core and other packages - corrupting the patching logic. Use the stub at `~/szkrabok-npx/` (a single `package.json` with a different package name, located outside the repo):

```bash
claude mcp add szkrabok -s local -- bash -c "cd ~/szkrabok-npx && npx -y @pablovitasso/szkrabok"
```

Run `szkrabok doctor` to get the correct path for your machine. Both commands write to `.mcp.json` in the repo root (project-local scope, gitignored).

**Verify which server is running** - after restarting, call `session_manage { "action": "list" }`. The response includes:

```json
{ "server": { "version": "1.0.25", "source": "/path/to/src/index.js" } }
```

`source` is the entry point Node was invoked with - local repo path for Config A, npx cache path for Config B. The same info is written to `~/.cache/szkrabok/startup.log` on every start.

### Server capability flags

The MCP server is fail-closed by default: tool arguments are treated as
hostile (see [hardening proposal](./features/20261024-claude-docker-hardening-proposal.md)).
Capabilities come from server argv only, never from tool arguments, toml or env.

| Flag | Grants |
|---|---|
| (none) | sessions, `browser_scrape`, page-sandbox `browser_run` (`code` is `(args) => result`, evaluated in the page) |
| `--spec-root <abs dir>` | `browser_run_test` / `session_run_test` confined to that dir; `browser_run path` from it (page mode) |
| `--allow-node-code` | legacy: Node-form `browser_run` (`(page, args)`), `scaffold_init`, unconfined test runs relative to the work root |
| `--allow-private-net` | navigation to `localhost`, loopback and private addresses |
| `--trust-project-config` | load `szkrabok.config.toml` from MCP roots and cwd (trusted projects only: a config can name an executable to launch) |
| `--work-root <abs dir>` | where sessions (`sessions/`) and test artifacts (`reports/`) go. Default: cwd |

Also in server mode: `szkrabok.config.toml` in cwd or in MCP roots is loaded
only with `--trust-project-config` (otherwise it is reported as `ignored`), and
`.env` is never loaded. Alternatives: `--config <path>`, `SZKRABOK_CONFIG`,
`SZKRABOK_ROOT` or the XDG user config. Invalid flags, including typos of
`--allow-*`/`--trust-*`, refuse startup (exit 2).
`session_manage list` reports `server.flags` and `server.capabilities`.

For local development with the previous behaviour, Config A becomes:

```bash
claude mcp add szkrabok -s local -- \
  node /absolute/path/to/szkrabok/src/index.js --allow-node-code --allow-private-net --trust-project-config
```

The client library (`spawnClient` / `mcpConnect`) and the selftests start
their private server with `--allow-node-code --allow-private-net` and
`SZKRABOK_ROOT=<caller cwd>`: they run in a trusted host context.

## Git safety

Irreversible git operations can silently destroy uncommitted work. The following commands are **forbidden** without explicit user confirmation:

| Command | Risk |
|---------|------|
| `git reset --hard` | Destroys all uncommitted changes in the working tree and index - unrecoverable |
| `git checkout .` / `git restore .` | Same as above for working-tree files |
| `git clean -f` / `git clean -fd` | Deletes untracked files/directories permanently |
| `git push --force` / `git push -f` | Overwrites remote history - loses others' commits |
| `git branch -D` | Force-deletes a branch even if unmerged |

**Rule:** before running any of these, describe the intended outcome to the user and wait for approval. If the goal is to undo a bad commit, use `git revert` (safe, adds a new commit) instead of `git reset --hard` (unsafe, destroys history).

**When a release script fails mid-way** (e.g. tag already exists), do NOT reset. Instead:
1. Identify what was partially done (`git log --oneline -3`, `git tag -l`)
2. Fix forward: delete only the conflicting tag, or adjust the version, or push what was already committed
3. Ask the user if the path is unclear

## Release workflow

```bash
# 1. Update dependencies (optional, deliberate — not automatic)
npm run deps:update
git add -A && git commit -m "chore: update deps"

# 2. Commit all feature/fix changes
git add -A && git commit -m "..."

# 3. Bump version, commit, tag, push
npm run release:patch    # or release:minor, release:major

# 4. Publish: npm and/or the GitHub release (both need their own auth)
npm run release:publish          # npm only — the gate runs via prepublishOnly
npm run release:publish-gitonly  # GitHub release only — the gate runs explicitly
npm run release:publish-both     # npm publish, then the GitHub release

# Or, any time after a release: just the GitHub release, ungated
npm run release:github
```

**`release:patch` / `release:minor` / `release:major`** does everything atomically:
- Bumps `package.json` + workspace versions (`--no-git-tag-version` suppresses npm's auto-tag)
- Creates a single `chore: release x.y.z` commit staging all version files
- Tags that commit as `vx.y.z`
- Pushes commit and tag

This ensures the tag always points at the release commit - no manual tag moves needed.

**`deps:update`** runs `npm-check-updates -u` across all workspaces then `npm install`. Run it deliberately before a release - not on every build. Dependency bumps are a conscious decision; CI always installs from the lockfile.

After running `deps:update`, pin all version specifiers to exact versions before committing (see [Dependency pinning](#dependency-pinning)). `npm-check-updates` writes ranges (`^`), and `npm install` may also restore `^` on freshly resolved packages - strip them manually or with:
```bash
node -e "
const fs = require('fs');
['package.json', 'packages/runtime/package.json'].forEach(f => {
  const p = JSON.parse(fs.readFileSync(f, 'utf8'));
  ['dependencies','devDependencies','peerDependencies'].forEach(k => {
    if (!p[k]) return;
    for (const [n, v] of Object.entries(p[k]))
      if (typeof v === 'string') p[k][n] = v.replace(/^[\^~>=]+/, '');
  });
  fs.writeFileSync(f, JSON.stringify(p, null, 2) + '\n');
});
"
npm install --ignore-scripts
```

The `prepack` guard prevents publishing without a version tag on HEAD.

`prepublishOnly` runs `npm run release:gate` (`npm run lint` + `scripts/smoke-test.js`) before every `npm publish`. The smoke-test packs a tarball, installs it in a fresh bare temp directory using `--foreground-scripts` (exercising the real postinstall pipeline: `apply-greasy-brands.js --strip` -> `apply-patches.js` -> `apply-greasy-brands.js` -> `verify-playwright-patches.js`), then runs `szkrabok --version` and `szkrabok doctor`. Chromium download is **not** part of postinstall - `postinstall.js` is retained for manual use but excluded from the chain. Install Chromium separately with `szkrabok doctor install` or `doctor detect --write-config`. Publish fails loudly if any step fails - catching lint errors, missing files, broken postinstall, or binary resolution issues before they reach npm.

**`release:publish` / `release:publish-gitonly` / `release:publish-both`** are one orchestrator (`scripts/release-publish.js`) with a `--target`; the tag check and the auth checks are shared. Every run first verifies that HEAD carries the tag matching `package.json`, then checks the auth it needs *before* mutating anything.

| Command | npm publish | GitHub release | Gate |
|---|---|---|---|
| `npm run release:publish` | yes | no | via `prepublishOnly` |
| `npm run release:publish-gitonly` | no | yes | explicit `npm run release:gate` |
| `npm run release:publish-both` | yes | yes | via `prepublishOnly` |

Flags: `--skip-gate` (GitHub-only runs; skips lint + smoke test) and `--force` (update the notes of an existing GitHub release instead of failing). The npm target checks `npm whoami` and fails with "Run: npm login"; the GitHub target uses `GH_TOKEN` or `gh auth status`.

The gate is `npm run release:gate` = `npm run lint && node scripts/smoke-test.js`. `prepublishOnly` calls the same script, so a direct `npm publish` is still gated. A GitHub-only release has no npm lifecycle, which is why the orchestrator runs the gate itself.

**`release:github`** creates or updates the GitHub release for the current package version, using hand-written `docs/releases/<version>.md` when present and generated notes otherwise. It is deliberately **ungated and npm-independent** — run it any time after a release, or skip it entirely. Prefer `release:publish-gitonly` when you want the gate.

Auth (pick one - `GH_TOKEN` avoids keyring prompts):
```bash
GH_TOKEN=<token> npm run release:github   # inline, no keyring
gh auth login && npm run release:github   # persistent gh session
```

Scaffolded consumer projects do **not** depend on `@pablovitasso/szkrabok` locally -
szkrabok runs as a global MCP server (via `npx` or `claude mcp add`). The scaffolded
`package.json` only adds `@playwright/test` and `smol-toml` as devDependencies.
Projects that also want standalone Playwright runs (Path B in `fixtures.js`) need to
`npm install @pablovitasso/szkrabok` manually - the dynamic import will fail with a
clear error if the package is absent.

## Upgrading playwright-core

playwright-core is pinned to an exact version (no `^`) and gets two independent patches at postinstall:

| Patch | Applied by | Source | Future |
|-------|-----------|--------|--------|
| rebrowser patches (Runtime.enable leak, UtilityScript rename, …) | `scripts/apply-patches.js` (`patch-package`) | `patches/playwright-core+<version>.patch`, generated by `packages/runtime/scripts/patch-playwright.js` | replaced by a rebrowser drop-in core |
| greasy brands (UA-CH brands for a custom user agent) | `scripts/apply-greasy-brands.js` | `packages/runtime/greasy-brands-patch.js` + `stealth-evasions/ua-brands.js` | stays: szkrabok's own, works on any core |

Postinstall order: `apply-greasy-brands.js --strip` → `apply-patches.js` → `apply-greasy-brands.js` → `verify-playwright-patches.js`. The strip comes first because patch-package hunks are line-position based: lines inserted ahead of them make the patch fail to apply. The greasy block's marker is a static revision (`REV`/`SW_REV`; a hash of the block would be unstable because the Playwright test runner transforms modules), so a block of another rev reads as unpatched and the next postinstall replaces it. The greasy patch needs no per-version work: it hooks `calculateUserAgentMetadata(options)` by pattern and fails loudly if that function is gone.

When upgrading:

> If the repo uses the Firefox engine (`[browser] engine = "firefox"`), also see
> [Refreshing Firefox binaries after a playwright-core upgrade](#refreshing-firefox-binaries-after-a-playwright-core-upgrade) —
> cached Firefox binaries can silently stop working after this upgrade.

1. Bump the version in `package.json` (both `playwright` and `playwright-core`). Use exact versions - no `^`:
   ```json
   "playwright": "<NEW_VERSION>",
   "playwright-core": "<NEW_VERSION>"
   ```
   Do the same in `packages/runtime/package.json`.

2. Install fresh files without running postinstall:
   ```bash
   npm install --ignore-scripts
   ```
   > **Note:** `npm install` may re-add `^` to the version specifier. After install, confirm both files still have exact pins (no `^`). Fix manually if needed.

3. Apply patches to the new version using the patch script:
   ```bash
   node packages/runtime/scripts/patch-playwright.js
   ```
   All 12 entries must report `patched`. If any fail, the script rolls back and exits 1 — the anchor string changed upstream and the patch script needs updating first.

   **Patch locations (as of 1.66.0):**

   Since 1.60.0 all server source is compiled into a single `lib/coreBundle.js` (esbuild). The patch script uses `patchSection(src, sectionPath, fn)` to scope each transform to its source module via esbuild-emitted `// packages/playwright-core/src/<path>` headers.

   | Patch | Section scoped to | What it does |
   |-------|------------------|-------------|
   | crConnection — `__re__` inject | `src/server/chromium/crConnection.ts` | Injects `__re__` Runtime.enable helpers into CRSession |
   | crDevTools — Runtime.enable | `src/server/chromium/crDevTools.ts` | Suppresses `Runtime.enable` (AST) |
   | crPage — Worker callsite | `src/server/chromium/crPage.ts` | Passes `targetId`+`session` to Worker constructor |
   | crPage — Runtime.enable | `src/server/chromium/crPage.ts` | Suppresses `Runtime.enable` (AST) |
   | crServiceWorker — Runtime.enable | `src/server/chromium/crServiceWorker.ts` | Suppresses `Runtime.enable` (AST) |
   | frames — executionContextsCleared | `src/server/frames.ts` | Emits `executionContextsCleared` on commit |
   | frames — context() rewire | `src/server/frames.ts` | Rewires `context()` to use `__re__emitExecutionContext` (preserves any `noUtilityWorld` guard) |
   | page — Worker constructor | `src/server/page.ts` | Adds `targetId`+`session` params after the legacy `onDisconnect` slot |
   | page — evaluateExpression | `src/server/page.ts` | Inserts `getExecutionContext()`, updates `evaluateExpression` |
   | page — PageBinding.dispatch | `src/server/page.ts` | Guards non-JSON payloads |
   | utilityScriptSource | `src/generated/utilityScriptSource.ts` | Renames `UtilityScript` class inside embedded string |
   | chromium — webdriver fix | `src/server/chromium/chromium.ts` | `REBROWSER_PATCHES_WEBDRIVER_FIX` (on by default): appends `--disable-blink-features=AutomationControlled` (merged with the user's own) to hide `navigator.webdriver`, and drops three page-observable default switches (`--disable-ipc-flooding-protection`, `--disable-popup-blocking`, and `ThirdPartyStoragePartitioning` from `--disable-features`) |

   **Side effect: no CDP console events.** With `Runtime.enable` suppressed, `Runtime.consoleAPICalled` never reaches Playwright. Anything that waits on a console message hangs until its timeout. The known case is `page.setContent()`: it waits for a `console.debug` tag and always times out (30s), even though the content is written. Use `page.evaluate(html => { document.open(); document.write(html); document.close(); }, html)` instead (see `tests/playwright/integration/scrape.spec.js`, R2 in the hardening feature file). The same likely applies to `page.on('console')` listeners; not verified.

   **Known drift between versions:**

   | Version | What changed |
   |---------|-------------|
   | 1.61.0 | `_updateUserAgent` local var renamed `options2` → `options`; `context()` in frames gained a `noUtilityWorld?.()` guard at the top |
   | 1.62.1 | Worker constructor/callsite param renamed `url2` → `url3` in both `crPage.ts` and `page.ts` sections |
   | 1.63.0 | `PageBinding.dispatch` param renamed `context2` → `context` in `page.ts` section |
   | 1.64.1 | crPage Worker callsite CDP session variable renamed `session2` → `session`; page.ts `Worker.evaluateExpression`/`Handle` param renamed `arg` → `arg2`. The patch script detects the session variable name. **1.63.0 is no longer covered:** its `page.ts` evaluate methods use the pre-rename `arg` form, which patch #9's fallback branch (now `arg2` / `_executionContext`) does not match, so the generator aborts before patch #12. The 1.63.0 patch was dropped — the shipped pin is 1.65.0. |
   | 1.65.0 | `Worker` gained `_executionContext(progress2)` (races `_executionContextPromise` against `openScope`) and the evaluate methods now delegate to it — the patch hooks `_executionContext` and keeps the race. `Frame.context()` promise locals renamed `contextOrDestroyedReason`/`destroyedReason` → `contextOrDestroyedError`/`destroyedError`, and `throw new Error(…)` → `throw` — the patch now anchors on the signature only and inserts ahead of the promise tail, so it survives that drift. Needs a fresh Chromium (`npx playwright install chromium`) and Firefox revision; `docs/development.md#refreshing-firefox-binaries-after-a-playwright-core-upgrade`.
   | 1.66.0 | Upstream removed `onDisconnect` from the Worker constructor. The patch preserves its positional slot so the same Chromium callsite works with either signature. Stock browsers now use Chromium 160.0.8195.19 (revision 1259) and Firefox 162.0 (revision 1586). |

   If a patch fails, the script rolls back and prints which anchor wasn't found. Update the anchor string in `patch-playwright.js`. The verify script, `doctor`, `launch()` and the patch tests only check markers, not anchors — no changes needed there unless you add or remove a patch. Markers live in one place: `packages/runtime/patch-check.js`.

4. Regenerate the patch file for the new version using `npm pack` + `diff`. `node_modules/playwright-core` must hold the rebrowser patches only (step 3 on a clean install, no greasy block) — the greasy block must never end up in the patch file:
   ```bash
   cd /tmp && npm pack playwright-core@<NEW_VERSION> && mkdir -p pw-clean && tar xzf playwright-core-<NEW_VERSION>.tgz -C pw-clean --strip-components=1
   cd <repo>
   python3 -c "
   import subprocess, textwrap
   ver = '<NEW_VERSION>'
   header = f'diff --git a/node_modules/playwright-core/lib/coreBundle.js b/node_modules/playwright-core/lib/coreBundle.js\n'
   r = subprocess.run(['diff', '-u',
     '--label', 'a/node_modules/playwright-core/lib/coreBundle.js',
     '--label', 'b/node_modules/playwright-core/lib/coreBundle.js',
     f'/tmp/pw-clean/lib/coreBundle.js', 'node_modules/playwright-core/lib/coreBundle.js'],
     capture_output=True, text=True)
   open(f'patches/playwright-core+{ver}.patch', 'w').write(header + r.stdout)
   print('done')
   "
   ```
   > **Note:** `npx patch-package playwright-core` will fail if old `.patch` files for previous versions are present in `patches/` — it tries to apply them all to the clean install. Use the `npm pack` + `diff` approach above instead.

5. Verify the full postinstall chain works on a clean install:
   ```bash
   rm -rf node_modules/playwright-core
   npm install playwright-core --ignore-scripts
   npm run postinstall
   npm run postinstall   # a second run (reinstall) must pass too
   ```
   Expected: patch-package reports `playwright-core@<version> ✔`, `[greasy-brands] injected`, verify script reports all `PASS`.

6. Run the patch tests:
   ```bash
   node --test tests/node/playwright-patches.test.js tests/node/ua-brands.test.js
   ```

7. If `@modelcontextprotocol/sdk` was also bumped, regenerate the MCP client:
   ```bash
   npm run codegen:mcp
   ```
   The registry hash embeds the tool schema - it must be regenerated whenever the SDK or tool definitions change.

8. Update `docs/development.md`:
   - Change the "Patch locations (as of X)" heading version number.
   - Add a row to the "Known drift between versions" table for any anchor strings that changed.

9. Commit:
   ```bash
   git add package.json packages/runtime/package.json package-lock.json patches/ packages/runtime/mcp-client/ docs/development.md
   git commit -m "chore: upgrade playwright-core to <NEW_VERSION>"
   ```

   Historical patch files are retained: `patches/` may hold patches for several versions. `scripts/apply-patches.js` filters to the patch matching the installed playwright-core version, so stale patches do not break postinstall. Do not delete old patch files manually.

## Refreshing Firefox binaries after a playwright-core upgrade

Unlike Chromium (auto-resolved, version-tolerant within a range), both stock Playwright
Firefox and `invisible_playwright`'s patched Firefox are pinned to a specific Juggler
wire-protocol revision baked into the binary. Bumping `playwright-core` can silently
break Firefox launches against an already-cached binary.

**Symptom:**

```
browserType.launchPersistentContext: Protocol error (Browser.setDefaultViewport):
ERROR: failed to call method 'Browser.setDefaultViewport' with parameters {...}
Found property "<root>.viewport.isMobile" - false which is not described in this scheme
```

Playwright 1.61 added an `isMobile` field to the Firefox `Browser.setDefaultViewport`
Juggler command (1.65.0 added `legacyInterceptor` to `Browser.setDownloadOptions` — see
[Engine seal caps the playwright version](#engine-seal-caps-the-playwright-version)).
A Firefox binary built before that protocol revision rejects the call outright and the
session never launches. This is not specific to `isMobile` — any
future Juggler protocol addition can break the same way. Confirmed upstream at
[invisible_playwright#48](https://github.com/feder-cr/invisible_playwright/issues/48).

**Fix — stock Playwright Firefox:**

```bash
npx playwright install firefox
```

Downloads the Firefox revision matching the installed `playwright-core` version to
`~/.cache/ms-playwright/firefox-<rev>/`. Old revisions are not auto-removed — prune
manually if disk space matters.

**Fix — invisible_playwright patched Firefox:**

The wrapper that owns `~/.cache/invisible-playwright/` moved from a bare
`pip install git+https://github.com/feder-cr/invisible_playwright.git` (this repo
vendors that state as of `v0.1.8`, binary `firefox-7`) to a published, sealed package
with a different cache-dir naming scheme (`v0.6.0`+, binary `firefox-18`+). Use the
current package, not the vendored one, to get a build with a compatible protocol:

```bash
python3 -m venv /tmp/invpw-venv   # or reuse an existing venv
/tmp/invpw-venv/bin/pip install invisible-playwright
/tmp/invpw-venv/bin/python -m invisible_playwright fetch
/tmp/invpw-venv/bin/python -m invisible_playwright version   # prints the resolved cache path
```

`fetch` checks the installed package's playwright pin against a "seal" and refuses (and
tells you) if the cached tree doesn't match — no silent stale-binary use. The seal also
carries the playwright range the engine speaks; `version` prints it. See
[Engine seal caps the playwright version](#engine-seal-caps-the-playwright-version)
before assuming a `fetch` can rescue a launch failure. Cache dir
naming changed from bare `firefox-<N>` to `firefox-<N>_<version>_<build>`;
`resolveFirefox()` in `packages/runtime/resolve.js` handles both (see
[docs/architecture.md — Firefox resolution](./architecture.md#firefox-resolution) —
sorting is numeric on `N`, not lexicographic, specifically so a two-digit revision like
`firefox-18` is correctly preferred over `firefox-7`).

### Engine seal caps the playwright version

The patched engine embeds one Juggler revision, so upstream publishes an explicit
playwright range in `invisible_core/seal.json` → `"playwright": { "min", "max" }`.
`python -m invisible_playwright version` prints both. As of 2026-11-11 that range is
`1.55.0`–`1.61.0` (invisible-playwright 0.49.1 → invisible-core 61.62.0, engine
`firefox-61`, Firefox 159.0, build `20261110161904`). Playwright 1.65.0 is therefore
**outside the seal**: it sends `Browser.setDownloadOptions.legacyInterceptor`, which
appeared in `playwright-core` 1.65.0 (absent from 1.63.0 and 1.64.1) and which no engine
in that range implements. Symptom:

```
ERROR: failed to call method 'Browser.setDownloadOptions' with parameters {...}
Found property "<root>.downloadOptions.legacyInterceptor" - false which is not described in this scheme
```

No available engine build fixes this, so `fetch` is pointless until upstream raises the
seal — the 300 MB engine download would only be rejected. Consequences:

- The `invisible_playwright` describe block in `tests/node/runtime/firefox-live.test.js`
  is gated on `MAX_SEALED_PLAYWRIGHT = '1.61.0'`; the skip line prints the installed
  `playwright-core` version. `SZKRABOK_RUN_INV_TESTS=1` force-runs it — use that after a
  `fetch` to prove a new engine works, then raise the constant.
- Firefox via `invisible_playwright` is unavailable as an engine on playwright 1.65.0.
  Chromium sessions, and stock Firefox on 1.65.0 (`firefox-1572`, Firefox 159.0), are
  unaffected.

**Bandwidth-limited browser downloads:** `scripts/throttle-proxy.js` is a rate-limited
reverse proxy Playwright can be pointed at, so a browser download does not saturate the
link:

```bash
node scripts/throttle-proxy.js &                     # 800 KiB/s on 127.0.0.1:8899
PLAYWRIGHT_DOWNLOAD_HOST=http://127.0.0.1:8899 npx playwright install chromium firefox
```

`RATE_BYTES_PER_SEC` sets the cap (default 800 KiB/s, ~5% under measured), `PORT`,
`HOST` and `ORIGIN` override the rest. Playwright downloads one file at a time, so the
cap holds for the whole run. Measured: 132 MB at 759 KiB/s, 119 MB at 772 KiB/s.

**After fetching either binary:** re-run `tests/node/runtime/firefox-live.test.js`
(skips gracefully if a binary is absent) and update any test file that pins an exact
cached revision path (e.g. `PW_FIREFOX`, `INV_FIREFOX` constants in that file) to match
what's now on disk.

## Dependency pinning

All dependencies in `package.json` and `packages/runtime/package.json` are pinned to exact versions (no `^` or `~`). This is a deliberate security measure:

- **Supply-chain integrity** - a semver range (`^1.2.3`) silently installs newer patch/minor releases without review. An exact pin (`1.2.3`) means every install everywhere uses the identical tarball. Combined with `package-lock.json` committed to the repo, the full dependency tree is reproducible and auditable.
- **Patch safety** - playwright-core patches are written against a specific compiled output. A silent minor bump can move the anchor strings the patch script relies on, causing patching to silently fail or produce wrong output.
- **Deliberate upgrades** - dependency bumps are a conscious decision, not a background event. New versions are tested before they land.

### Rules

1. **No `^`, `~`, `>=`, or `*` in `dependencies` or `devDependencies`** - exact version only.
2. `peerDependencies` may use ranges (`>=`) since they express compatibility, not a resolved version.
3. After any `npm install` that touches `package.json`, verify no range specifiers were re-introduced:
   ```bash
   grep -E '"\^|"~|"\*|">=' package.json packages/runtime/package.json
   ```
   That command should produce no output (only `engines.node` and `peerDependencies` ranges are acceptable).
4. When bumping a package, always update **both** `package.json` and `packages/runtime/package.json` if the package appears in both (e.g. `playwright`, `playwright-core`, `smol-toml`, `@modelcontextprotocol/sdk`).

### Legacy profile-plugin override

The root manifest scopes `puppeteer-extra-plugin-user-data-dir@2.3.3` to the
pinned stealth plugin. Version 2.3.3 uses Node's built-in cleanup instead of
bringing in `rimraf@3` and the affected `glob@7` ([GHSA-c6wh-w8c3-cv3g](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g)).
Szkrabok does not load the profile plugin: the existing launch-hook tests
verify it stays disabled.

This override applies when Szkrabok is the install root (including its GitHub
source checkout). npm ignores overrides declared by a dependency, so installing
Szkrabok as a dependency in another project does not inherit the override.

### Held back by the Node floor

`engines.node` is `>=20.0.0`, so `npm run deps:update` (npm-check-updates) must not be run blindly:

| Package | Latest | Held back at | Why |
|---------|--------|--------------|-----|
| `commander` | 15.1.0 | 14.0.3 | 15.x needs Node `>=22.12.0` |
| `@babel/parser` / `traverse` / `generator` / `types` | 8.x | 7.29.x | 8.x requires newer Node and is ESM-only; `patch-playwright.js` uses `require()` on them |

Szkrabok uses Playwright, not Puppeteer. The stealth plugins run through `playwright-extra`; neither of the optional Puppeteer packages needs to be installed.

## Consumer projects

| Project | Location | What it uses |
|---------|----------|-------------|
| `szkrabok-p4n` | `../szkrabok-p4n/` | `@szkrabok/runtime`, `@szkrabok/runtime` |

When releasing, update the dependency path in each consumer project's `package.json` and run `npm install`.

## ESLint

Config lives in `eslint.config.js` (flat config, ESLint v9+). Rules: `eslint:recommended` base, `no-unused-vars` as error (unused args and caught errors may be prefixed `_`), `eqeqeq`, `no-throw-literal`, `prefer-const`, `no-var`. Browser globals are added for files that pass callbacks to `page.evaluate()` / `addInitScript()`. Architectural boundary rules (no direct `chromium.launch*`, no stealth imports, no runtime subpath imports outside `packages/runtime/`) are enforced via additional file-scoped config blocks.

```bash
npm run lint        # runs standalone
npm run test:self   # lint runs as the first step before Playwright + node tests
```

**Prefer code rewrites over `eslint-disable`.** If a lint rule fires, the first instinct should be to restructure the code so the rule no longer applies - not to suppress it. Suppressions hide real issues and accumulate silently. `reportUnusedDisableDirectives` is enabled and will error on any stale suppression.

If suppression is genuinely unavoidable (e.g. a rule misfires on intentional code with no clean rewrite), use the `-- <reason>` format so the intent is explicit and reviewable:

```js
// eslint-disable-next-line no-empty -- intentional: signal file absence is a no-op
catch {}
```

Never suppress without an explanation.

## Coding Style

- **No repeated string literals for dispatch.** If a string (tool name, event type, key) controls branching in more than one place, put it in a registry/map keyed by that string. The string appears once as the key; behaviour is a value. Adding a new case = adding one entry, not touching multiple `if`/`switch` blocks
- **No ANSI codes in programmatic output.** Subprocess output piped into structured data must be clean text. Set `FORCE_COLOR=0` (or equivalent) when spawning CLI tools whose output is parsed or logged
- **Fail fast - no silent fallbacks.** Do not substitute empty values (`?? 0`, `?? []`, `?? 'unknown'`) for data that should always be present. If a field is unexpectedly missing, let it throw - that is a real bug and should surface immediately. Only use fallbacks for fields that are genuinely optional by design (e.g. `error` on a passing test result). Masking missing data with defaults hides bugs and produces silently wrong output

## Claude Code pitfalls

Known Claude Code behaviours that affect development quality in this repo,
with mitigations as installable hooks.

### Simplicity bias — complexity underestimation mid-turn

**Problem:** Claude frequently uses the words "simple" or "simplest" in its
chain of thought or text output. When this happens, it silently lowers the
quality bar for the rest of the turn: edge cases are skipped, existing code
is not read, assumptions replace investigation. By the time the user sees the
output, multiple tool calls have already executed under the oversimplified
framing.

Upstream report: [anthropics/claude-code#42796](https://github.com/anthropics/claude-code/issues/42796)

Feature spec: [docs/features/20260407-simplicity-guard-hook-done.md](./features/20260407-simplicity-guard-hook-done.md)

**Mitigation:** `hooks/simplicity-guard.sh` — a `PreToolUse` hook that scans
the transcript delta for the trigger words and blocks the next tool call,
forcing a user interaction point.

Install:

```bash
# Option A: symlink (hook picks up source changes automatically)
mkdir -p ~/.claude/hooks
ln -s "$(pwd)/hooks/simplicity-guard.sh" ~/.claude/hooks/simplicity-guard.sh

# Option B: copy
cp hooks/simplicity-guard.sh ~/.claude/hooks/simplicity-guard.sh
chmod +x ~/.claude/hooks/simplicity-guard.sh
```

Register in `~/.claude/settings.json`:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "",
        "hooks": [
          {
            "type": "command",
            "command": "~/.claude/hooks/simplicity-guard.sh"
          }
        ]
      }
    ]
  }
}
```

The hook uses `(device, inode, offset)` state tracking (state file at
`$transcript.simplecheck.state`) so it reads only new transcript bytes on
each invocation — I/O stays O(delta) regardless of session length. See the
script header for full design rationale.

## Config modules (`config/`)

TypeScript modules used only by `playwright.config.js` - not by the runtime or MCP server.

| Module | Purpose |
|--------|---------|
| `env.ts` | Single reader for all relevant `process.env` vars |
| `paths.ts` | All filesystem paths (sessions dir, config file, test dirs) |
| `toml.ts` | `loadToml()` - loads + deep-merges base and local TOML |
| `preset.ts` | `resolvePreset()` - for playwright.config.js use only |
| `session.ts` | `resolveSession()` - session paths from env + paths |
| `browser.ts` | `resolveExecutable()` - finds bundled or system Chromium |
| `projects.ts` | `integration`, `e2e` project definitions |

Do not import these in `src/` or `packages/runtime/` - the runtime has its own `config.js`.
