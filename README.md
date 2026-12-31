# FlowCheck

**Skydive tests your UI. Codex fixes the code. FlowCheck reruns the same tests.**

[**Try the Mac workflow ↗**](https://pumpkinslemon.github.io/flowcheck/#live) · [See a sample report](https://pumpkinslemon.github.io/flowcheck/#replay) · [简体中文](README.zh-CN.md) · [CLI guide](docs/guide.md) · [CI](https://github.com/PumpkinsLemon/flowcheck/actions/workflows/ci.yml)

[![Workflow example. Skydive clicks Recalculate, Codex patches the pricing condition and FlowCheck checks the cart, API and saved order again.](docs/assets/flowcheck-en.png)](https://pumpkinslemon.github.io/flowcheck/)

## From a failed click to a verified fix

1. **Skydive operates the app.** FlowCheck uses the Git diff to select configured cases. Skydive performs the page actions in Chrome while FlowCheck checks the UI and network traffic. The same plan can also run unit tests, call APIs directly and check database rows.
2. **Codex gets the failure evidence.** With `--fix`, a confirmed failure triggers one Codex CLI repair attempt in your checkout. Blocked or unexecuted steps stop automatic repair.
3. **FlowCheck tests the patch.** It restarts the managed service, asks Skydive to repeat the original page actions and compares both rounds against the same assertions. A failed retest stays visible.

## Try Skydive + Codex on macOS

Requires Node.js 24+, npm, Git, Chrome, Swift, [Skydive](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows) set up for typed instructions and a signed-in [Codex CLI](https://developers.openai.com/codex/cli/). The [live demo](scripts/skydive.mjs) creates a separate copy of the sample shop with a pricing bug.

```sh
git clone --depth 1 https://github.com/PumpkinsLemon/flowcheck.git
cd flowcheck
npm ci --ignore-scripts
npm run demo:skydive -- --check
npm run demo:skydive
```

`--check` only inspects prerequisites. Type `RUN` in the live demo to authorize desktop control, account usage and code edits in the sample. Close private windows and keep the mouse and keyboard free. The shop copy and run reports remain under `dist/skydive/` for review.

For your own configured project, use `flowcheck test --ui skydive --fix`. See the [execution flags and replay rules](docs/guide.md#repair-and-retest) before enabling service startup, project commands or writes.

## Inspect a regression without using your desktop

The [interactive replay](https://pumpkinslemon.github.io/flowcheck/#replay) uses recorded CI results from headless Chrome and a scripted restoration of the original rule. It shows what the assertions catch. It does not record a live Skydive or Codex session.

Change `subtotal >= 100` to `subtotal > 100`. The shop still creates the order. Even reading it back from the API and comparing it with the database passes. Both have the same wrong number.

| Check for two ¥50 items | Expected | Broken rule | Restored rule |
| --- | --- | --- | --- |
| `POST /api/orders` | 201 | 201 | 201 |
| Response `amount` | ¥80 | **¥100** | ¥80 |
| Stored `orders.amount` | ¥80 | **¥100** | ¥80 |
| Cart text equals ¥80 | Match | **Mismatch** | Match |

[Compare the recorded runs](https://pumpkinslemon.github.io/flowcheck/#cases) or inspect the [pricing function](examples/shop/api/pricing.mjs). FlowCheck selects cases from your test plan. You define the business rules it should enforce.

### Reproduce the CI replay

After cloning and installing as above, run `npm run demo:api` for four backend cases without Chrome. Run `npm run demo` for all five cases, including headless Chrome. The backend run goes from **2/4 to 4/4** and the full run from **2/5 to 5/5**. Open the printed `index.html` to compare the rounds. Both commands run without AI credentials.

## Try your own change

From the FlowCheck checkout, point the CLI at another Git repository. **Impact analysis requires no configuration** and runs no project commands.

```sh
node bin/flowcheck.mjs impact --root /path/to/your/repo
```

| Stage | What happens |
| --- | --- |
| **Trace** | Follow imports, route references and table names through changed and previous revisions. Inspect the path from a service to its callers. |
| **Select** | Match files, endpoints and tables to cases in `flowcheck.json`. Keep controls with `always: true` or use `--page` for a page and its linked requests. |
| **Verify** | Run existing tests, send independent HTTP requests, reuse a response ID in a read-only SQL query, or check a browser interaction and its network traffic together. |
| **Retest** | Rerun the same selected cases after a fix. See both rounds in one report. A changed configuration, target origin or browser driver requires a new plan. |

For the short `flowcheck` command, run `npm link` in this checkout. Then switch to your application. Use the [example plan](examples/shop/flowcheck.json), [schema](schemas/flowcheck.schema.json) or [walkthrough](docs/guide.md) to create `flowcheck.json`.

```sh
flowcheck plan
flowcheck test --case amount
```

After a fix, run `flowcheck retest --run <run-id>` with the printed run ID and the original flags.

### Coverage and limits

- **Code** · Common JavaScript/TypeScript, Vue and Node patterns, Python imports and FastAPI/Flask routes, Java classes and Spring MVC mappings. File-level analysis can miss dynamic routes, reflection and cross-repository calls. Use `covers` to fill gaps. A broader run can include all configured cases.
- **Databases** · SQLite, PostgreSQL and MySQL. Checks use parameterized reads. Your HTTP requests and browser actions can still write data. Use isolated fixtures.
- **Browser** · Headless Chrome for reproducible clicks. Optional Skydive on macOS for an authorized desktop session. Standard CLI messages and detailed reports currently use Chinese. The shop replay is bilingual.
- **Codex** · Optional. Inspect `repair.md` yourself or opt in to a single Codex CLI repair attempt with `--fix`. Review [permissions and replay rules](docs/guide.md#repair-and-retest) first.

Each application run writes `report.html` and `report.json` in `.flowcheck/runs/<run-id>/`. A failed assertion adds `repair.md`. Add `.flowcheck/` to your application's `.gitignore`.

## Development

```sh
npm run format:check
npm run check
npm run test:browser
```

[CI](.github/workflows/ci.yml) also tests PostgreSQL and MySQL in disposable containers and type-checks the Mac bridge. Only the built-in shop replay is deployed to GitHub Pages. [Report a missed dependency or a surprising result](https://github.com/PumpkinsLemon/flowcheck/issues/new) with a minimal example and no credentials.
