# Test plan

Cola does not have to be the guinea pig. Run these against a local DSH install.

## Static

```bash
npm install
npm test
npm run typecheck
scripts/test-dsh.sh 0.2.2-rc.5   # typecheck and tests against that DSH in a temporary copy
scripts/test-dsh.sh 0.3.0-rc.2
```

`npm test` runs against DSH 0.4.0 (devDependencies). All three lines must pass before a release.

`tests/static-call-sites.spec.ts` greps skills and docs for harness leftovers:

- Cursor `AskQuestion`, `TodoWrite`, `~/.cursor/rules`
- Cursor panel slugs (`claude-fable-5-thinking-max`, `gpt-5.6-sol-max`, `grok-4.6-fast-xhigh`, `claude-opus-5-thinking-xhigh`)
- `subagent_type`, grok `get_task_output`, grok `scheduler_create`
- spawn docs sending `reasoning_effort` / `thinking`
- `cursor-team-kit`, `/deslop` as a required control skill

`tests/harness-boundaries.spec.ts` scans every shipped file under `skills/`, `agents/` and `docs/` plus README and HARNESS, scripts included:

- Cursor local state (`~/.cursor/...`), Cursor-only tools and env vars
- DSH private APIs (`SessionPersistence`, `.locate(`) and `ctx.*` in model-facing text
- Bun's spawn APIs outside `bootstrap.ts`, and any other subprocess API outside the known list. A new one fails until it is reviewed and reported for the company mirror (`oops` replaces every Bun spawn call).

Each rule's allow list names the file and why it is acceptable; a stale entry also fails.

## Live check

Install the candidate into a web profile, start the Host, and read its state without sending a model request:

```bash
dsh plugin --profile web add <path or github:owner/pstack-dsh#tag>
dsh web --no-open      # prints "[pstack-dsh] loaded", then the URL with its token
```

From a page opened at that URL, POST `{ type: 'client-request', rpcId, method, payload: { args } }` to `/api/<method>`:

- `agentPresets/list` with `args: {}` lists `pstack-poteto` and `pstack-comment-sicko`, neither `broken`.
- `skills/list` with `args: { request: { sessionId } }` lists every bundled skill under `node_modules/pstack-dsh/skills/`.

With a model (needs a real request): ask a session to start one child with DSH's built-in `subagent` tool (not `pstack_spawn`) and have the child read poteto-mode and quote its first heading. The child must use the read tool on the absolute path from its system context and must not call `skill` for poteto-mode. Also run both `pstack_spawn` modes (`run_in_background` true and false) on DSH 0.2.2-rc.5, 0.3.0-rc.2 and 0.4.0-rc.2.

## Catalog / overlay (no network models required)

`tests/catalog.spec.ts` and `tests/overlay.spec.ts` cover:

- empty host → `selectableCount === 0`, `inheritParent: true`, oauth recommend line
- API-key route only when `credentials.describe` says configured
- unsigned vendor ids are not listed
- overlay write rejects a route that is not selectable
- overlay write rejects `reasoningEffort` when that route has no efforts
- overlay write rejects an effort id the live adapter did not list
- missing overlay file → every role inherits
- Settings snapshot/save uses the same overlay path and rejects unsigned slugs (`tests/settings-api.spec.ts`, `tests/settings-draft.spec.ts`)

## Manual Settings (EDITH / local DSH Web)

After the bundle has been activated on the intended Host (initial bundle installation requires an authorized Host restart):

1. Open Settings (sidebar gear) → **pstack** / **pstack 角色**.
2. With no keys and no oauth store: inherit-only, oauth recommend line, Save still writes inherit overlay.
3. Add `DEEPSEEK_API_KEY` or sign in through dsh-oauth-login. The role selector updates from Host notifications, without a page reload. Effort options match `resolveModelInfo` or are omitted.
4. Save. `$DSH_HOME/pstack-dsh.json` matches the form. `pstack_spawn` does not grow `model` / `reasoning_effort` fields.
5. `/setup-pstack` only points at Settings → pstack. It does not run a TUI picker.
6. Leave role/effort edits unsaved, then refresh models or receive a login/logout notification. Choices update; drafts and Save's dirty state remain. A selected route that disappears is marked unavailable rather than silently displaying inherit.

`node tests/settings-refresh.browser.mjs [candidate/lib/client.js]` checks these UI behaviors on the existing `127.0.0.1:43127` Host using the globally pinned Playwright runtime. Snapshot responses and Host notifications are simulated only in that test page; no login, saved overlay or server process is changed. Supplying a candidate bundle tests it before live publication.

## Build

`lib/` is committed, so installing pstack never builds it. Rebuild `lib/` after changing `src/`, and commit it with the source change.

The build uses the official DSH client preset `packages/client/tsdown.client.ts` and the `tsdown` installed with it. That preset is not published to npm, so it comes from a deepseek-harness git checkout (the preset stamps the checkout's commit, so a source tarball does not work). The committed `lib/` is built and gate-checked with the `dsh-v0.2.2-rc.1` toolchain below; that tag is only the build toolchain, not a supported runtime (supported runtimes are 0.2.2-rc.5, 0.3.0-rc.2 and 0.4.0-rc.2):

```sh
git clone --depth 1 --branch dsh-v0.2.2-rc.1 https://github.com/deepseek-ai/deepseek-harness.git ~/dev/deepseek-harness
cd ~/dev/deepseek-harness && pnpm install --frozen-lockfile --filter @deepseek-ai/dsh-root --ignore-scripts
cd - && DSH_SOURCE=~/dev/deepseek-harness npm run build
```

The build script is POSIX shell.
