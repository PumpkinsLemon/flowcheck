# FlowCheck CLI guide

[Project overview](../README.md) · [简体中文用例指南](cases.md) · [Interactive example](https://pumpkinslemon.github.io/flowcheck/)

## Test with Skydive and repair with Codex

On macOS, follow the [setup instructions](../README.md) and run `npm run demo:skydive -- --check`. This checks prerequisites only. To use the visible desktop and account quota, close private windows and run `npm run demo:skydive` in a terminal. Type `RUN` to start. Stop active desktop actions in the Skydive client if you need to cancel.

The demo introduces a pricing error in a separate Git checkout under `dist/skydive/`. On a confirmed failure it invokes Codex CLI once, restarts the sample service and repeats the original cases with Skydive. Compare `.flowcheck/pricing.before.mjs` with `api/pricing.mjs` in that copy and inspect the report. There is no scripted fix or headless fallback in this mode. The separate [CI replay](https://pumpkinslemon.github.io/flowcheck/#replay) uses a scripted restoration.

For your own trusted project, start with `flowcheck plan` and `flowcheck test --ui skydive --fix`. When the selected cases need to start a local server, run project test commands and make writes against disposable data, explicitly enable those capabilities.

```sh
flowcheck test --ui skydive --fix --start --project-tests --writes
```

## Start with one assertion

Run `npm ci --ignore-scripts` in the FlowCheck checkout. Use `node /path/to/flowcheck/bin/flowcheck.mjs` in place of `flowcheck` below, or run `npm link` in the checkout first. Run the commands below at the root of the application you want to test.

```sh
flowcheck impact
flowcheck impact --base main --json
flowcheck impact --files api/pricing.py,web/cart.ts
```

The default comparison includes staged, unstaged and untracked files. A clean working tree uses the last commit. The analyzer reads up to 4,000 files, roughly 30 MB total, 500 KB per file and 120 previous file revisions. Read the warnings if a scan is incomplete. A shared entry point or uncertain mapping may expand the run to all registered cases.

Save `flowcheck.json` in your application root. This example assumes the application already serves `GET /api/quote` on port 3000. Adapt the endpoint and price rule to your application. The bundled shop uses POST and has a [separate plan](../examples/shop/flowcheck.json).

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

| Goal | Command |
| --- | --- |
| Review what matched and why | `flowcheck plan` |
| Run cases affected by a change | `flowcheck test` |
| Restrict a run to case IDs | `flowcheck test --case amount,orderLookup` |
| Check a page and linked HTTP tests | `flowcheck test --page /orders --ui headless` |
| Run all registered cases | `flowcheck test --all --project-tests --writes --ui headless` |
| Repeat the original selection | `flowcheck retest --run <run-id>` with the original execution flags |

Use one range selector per command. `--page` includes direct HTTP tests with the same method and normalized path, plus cases marked `always: true`. Add `--json` for structured output. The exit code is 0 for a passing selection, 1 for failed assertions and 2 for invalid configuration or an incomplete run without an assertion failure. An empty selection cannot pass.

## Connect the layers

Each case has a unique `id`, a `name` and ordered `steps`. A case can reuse earlier values by name. `{{runId}}` is a fresh per-case identifier on every run.

- **HTTP** · Specify `method`, `path`, optional `query` or `json` and `expect.status`. Check JSON fields by dot path, such as `items.0.price`. Literal comparisons preserve types. Supported operators are `eq`, `exists`, `contains`, `gte` and `lte`. Use `save` to capture scalar fields. Responses for JSON assertions are limited to 1 MiB. Requests time out after 8 seconds by default and do not follow redirects.
- **Database** · Define `databases` at the top level. Choose `sqlite` with a project-relative `file`, or `postgres` / `mysql` with a `urlEnv` that names an environment variable prefixed with `FLOWCHECK_`. Use a dedicated read-only user. For local MySQL TCP checks, a trusted PEM server public key can be supplied through the URL variable's name with `_SERVER_PUBLIC_KEY` appended. Remote connections require TLS and an explicit `--allow-db-host host:port`.
- **Browser** · `web` checks the main document and requests from the same tab. Give the headless driver a sequence of unique selectors in `click`. Set `phase` to `load` for requests expected before the first trusted input. Without a phase, a rule applies to the interaction. Use `uiOnlyReason` when an operation is entirely local. Each step starts with an isolated browser profile.
- **Project tests** · A `test` step runs `argv` in your checkout and checks the exit code. Examples include `["node","--test","tests/orders.mjs"]`, `["python3","-m","pytest","tests/test_orders.py"]` and `["mvn","-q","-Dtest=OrderServiceTest","test"]`. A zero exit code cannot prove that your test framework discovered the intended tests.

The [shop's checkout case](../examples/shop/flowcheck.json) checks for zero rows with its request key, creates an order, saves its ID, checks the row against an expected amount and reads the order back. A database step uses a table name, equality or NULL conditions and an expected count. Row checks and captures require exactly one row. Optional `waitMs` retries the read for eventually consistent writes. The runner never takes raw SQL in a case.

## Repair and retest

Review the test manifest and commands before running a trusted checkout. Only enable the options you need.

| Option | Effect |
| --- | --- |
| `--start` | Starts `service.argv` on the configured local port, waits for `service.ready` and stops that process after the round. The service receives `FLOWCHECK_PORT`. |
| `--project-tests` | Runs configured project commands. |
| `--writes` | Allows declared write requests. Browser and project actions can also change data. Use disposable test fixtures. |
| `--allow-origin https://qa.example.com` | Allows the specified remote test origin. Keep credentials out of URLs, names and reports. Use `headersFromEnv` for request headers. |
| `--ui skydive` | Uses the visible desktop on macOS and consumes Skydive quota. Run `flowcheck doctor` first. Stop Skydive itself if a desktop action is still running after cancellation. |
| `--fix` | Runs an authenticated Codex CLI with workspace write access. This can edit source code and consume account usage. |

If you prefer to repair the application yourself, inspect `.flowcheck/runs/<run-id>/repair.md`, make the change, restart the service and run `flowcheck retest --run <run-id>` with the original target, driver and permissions. Your original report stays available.

Automated repair requires a confirmed failure with no blocked or unexecuted steps. The runner attempts one repair and retest. Cases containing browser actions or HTTP writes must have `replayable: true` before a retest. Confirm that repeating them is safe. A managed service restarts on each round. For a separately managed service, make sure the new code has loaded. Review the final diff and check that the tests themselves are still valid.
