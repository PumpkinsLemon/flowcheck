# FlowCheck

**English** · [简体中文](README.zh-CN.md)

FlowCheck traces a Git change to the pages, HTTP endpoints and database tables it may affect, then runs the matching regression tests. One report shows what the application displayed, what the API returned and what the database stored.

Suppose a pricing rule changes from `>= 100` to `> 100`. An order worth exactly 100 should cost 80 after the discount. The server still returns HTTP 201 and the cart still shows success. FlowCheck checks the amount against the business rule at each layer, so it catches the error even when all three layers agree on the wrong value.

## Try it locally

Use Node.js 24 or later, npm and Git. Chrome or Chromium is required for the browser demo. Impact analysis, direct HTTP tests and database checks can run without a browser.

```sh
npm ci --ignore-scripts
npm run demo
```

The demo copies the [sample shop](examples/shop) into a temporary Git repository, introduces the pricing bug, restores the original implementation and repeats the same five cases. It uses a local HTTP service, SQLite and headless Chrome. It never invokes Codex or Skydive.

| Sample case | With the bug | After restoring the fix |
| --- | --- | --- |
| Pricing at the discount threshold | Fail | Pass |
| Order total in the response and database | Fail | Pass |
| Invalid quantity rejected without inserting a row | Pass | Pass |
| Price below the threshold | Pass | Pass |
| Cart display and quote response | Fail | Pass |

Open `dist/demo/<run-id>/report.html` to compare both rounds. The CLI and generated reports currently use Chinese.

To try only the backend, run this from the FlowCheck repository. It starts and stops the sample service and writes test orders to the shop's local SQLite file.

```sh
node bin/flowcheck.mjs test --root examples/shop --case checkout,reject,control --start --writes
```

## Use it in your project

1. Run `npm ci --ignore-scripts` in the FlowCheck checkout. Use `node /path/to/flowcheck/bin/flowcheck.mjs` directly or run `npm link` there to make the `flowcheck` command available.
2. In your application's Git root, run `flowcheck impact`. This reads the change set and dependency graph without starting the application or requiring a configuration file.
3. Add `flowcheck.json` in the same directory. Define the expected behavior using your application's contract. See the [sample configuration](examples/shop/flowcheck.json), [JSON Schema](schemas/flowcheck.schema.json) and [case reference in Chinese](docs/cases.md).
4. Ignore `.flowcheck/`, local databases and credential files in the application's `.gitignore`. Run `flowcheck plan` to review the chosen cases and their selection reasons before running `flowcheck test`.

For a service that exposes `GET /api/quote`, this example checks the price of two items. Adapt the URL, paths and expected values to your application.

```json
{
  "baseUrl": "http://127.0.0.1:3000",
  "cases": [
    {
      "id": "amount",
      "name": "Two items qualify for the discount",
      "covers": ["api/pricing/**", "src/pages/Cart.vue"],
      "steps": [
        {
          "type": "http",
          "method": "GET",
          "path": "/api/quote",
          "query": {"quantity": 2},
          "expect": {"status": 200, "fields": {"amount": 80}}
        }
      ]
    }
  ]
}
```

## Commands

| Goal | Command |
| --- | --- |
| Trace local changes | `flowcheck impact` |
| Compare with a branch or commit | `flowcheck impact --base main --json` |
| Preview cases for selected files | `flowcheck plan --files api/pricing.py,web/cart.ts` |
| Run affected cases | `flowcheck test` |
| Check a page and related endpoints | `flowcheck test --page /orders --ui headless` |
| Run specific cases | `flowcheck test --case amount,orderLookup` |
| Run all configured cases | `flowcheck test --all --ui headless --project-tests --writes` |
| Start the configured local service | Add `--start` |
| Use Skydive on a Mac | Run `flowcheck doctor`, then opt in with `--ui skydive` |
| Repeat the original plan | `flowcheck retest --run <run-id>` with the original target, driver and execution flags |
| Ask Codex CLI for one repair and retest | `flowcheck test --fix` with the required execution flags |

## How selection works

FlowCheck checks staged, unstaged and untracked files. On a clean working tree, it examines the latest commit. It considers earlier revisions of changed files to find deleted or renamed routes.

The analyzer recognizes common JavaScript and TypeScript imports, Vue pages, HTTP clients, Node routes, Python imports, FastAPI and Flask decorators, Java class references, Spring MVC mappings, SQL and common ORM table names. These file-level heuristics can miss dynamic routes, reflection or dependencies in other repositories. Add `covers` patterns to explain project-specific relationships.

Cases match by file, endpoint or table. Use `always: true` for control cases. Changes to shared entry points, scan limits or a lack of reliable matches can expand selection to all configured cases. The scanner considers up to 4,000 files, roughly 30 MB in total, 500 KB per file and 120 prior file revisions. Review the warnings in the plan for gaps.

`--page` selects cases registered for that page, direct HTTP tests with the same method and route, and control cases. `--all` runs every configured case. You supply the business expectations and test data.

## Execution and reports

- **HTTP and SQL** · A test can capture an order ID from a JSON response and use it in a read-only check against SQLite, PostgreSQL or MySQL. Pass credentials through the configured environment variables. Use `--writes` only with disposable or recoverable test data.
- **Project commands and desktop access** · `--start` and `--project-tests` execute commands from the project. Use them only in trusted checkouts. `--ui skydive` uses the visible macOS desktop and Skydive quota. Web interactions can change server data.
- **Repair** · `--fix` lets the signed-in Codex CLI edit the application and rerun the selected cases once. Write and browser cases require `replayable: true` before a retest. Review the diff and ensure the service reloads the fix. See [Codex integration options in Chinese](docs/codex.md).
- **Evidence** · Each run writes `report.html` and `report.json` under `.flowcheck/runs/<run-id>/`. A failed assertion also produces `repair.md`. Use `--json` for machine-readable output.

| Exit code | Meaning |
| --- | --- |
| `0` | All selected cases passed |
| `1` | At least one assertion failed |
| `2` | Invalid configuration, no cases or an incomplete run without a failed assertion |

## Development

```sh
npm run format:check
npm run check
npm run test:browser
npm run demo
```

The [GitHub Actions workflow](.github/workflows/ci.yml) runs Linux and browser tests, starts disposable PostgreSQL and MySQL services, and type-checks the macOS bridge. It uses no model or desktop control. Only run `npm run test:services` against dedicated local test databases. The integration fixtures create and remove their own tables. The application database checker issues read-only queries.
