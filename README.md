# FlowCheck

**Turn a Git diff into a regression plan. Check what the UI shows, the API returns and the database stores.**

[**Try the interactive demo ↗**](https://pumpkinslemon.github.io/flowcheck/) · [简体中文](README.zh-CN.md) · [Example tests](examples/shop/flowcheck.json) · [CLI guide](docs/guide.md) · [CI](https://github.com/PumpkinsLemon/flowcheck/actions/workflows/ci.yml)

[![FlowCheck demo. The orders API returns 201 but a missing equals sign makes a ¥100 cart cost ¥20 too much. Two of five cases pass before the fix and all five pass after.](docs/assets/flowcheck-en.png)](https://pumpkinslemon.github.io/flowcheck/)

## What a status check misses

Change `subtotal >= 100` to `subtotal > 100`. The shop still creates the order. Even reading it back from the API and comparing it with the database passes. Both have the same wrong number.

| Check for two ¥50 items | Expected | Broken rule | Restored rule |
| --- | --- | --- | --- |
| `POST /api/orders` | 201 | 201 | 201 |
| Response `amount` | ¥80 | **¥100** | ¥80 |
| Stored `orders.amount` | ¥80 | **¥100** | ¥80 |
| Cart text equals ¥80 | Match | **Mismatch** | Match |

[Compare the recorded runs](https://pumpkinslemon.github.io/flowcheck/#cases) or inspect the [pricing function](examples/shop/api/pricing.mjs). FlowCheck selects cases from your test plan. You define the business rules it should enforce.

## Reproduce it locally

You need Node.js 24+, Git and npm. The first command sequence runs the unit, HTTP and SQLite tests without Chrome, Docker or an AI account.

```sh
git clone --depth 1 https://github.com/PumpkinsLemon/flowcheck.git
cd flowcheck
npm ci --ignore-scripts
npm run demo:api
```

**Expect a failing first round.** The demo introduces the bug in a temporary copy of the shop, then restores the original rule. The backend run goes from **2/4 to 4/4**. To add the cart and the network request triggered by a real click, run the full example with Chrome or Chromium installed.

```sh
npm run demo
```

The full run goes from **2/5 to 5/5**. Open the printed `index.html` to switch between rounds in English or Chinese. The CLI also saves the detailed reports and failure evidence under `dist/demo/<run-id>/`. Neither demo calls Codex or controls your desktop.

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
