# FlowCheck

[English](README.md) · **简体中文**

FlowCheck 从 Git 改动追踪可能受影响的页面、接口和数据表，自动选择对应的回归用例。你可以在同一份报告里对照页面显示、接口返回和数据库实际保存的结果。

例如，后端把满减条件从 `>= 100` 改成了 `> 100`。一笔正好 100 元的订单，优惠后应付 80 元。即使下单接口返回 HTTP 201，购物车也提示成功，FlowCheck 仍会用业务预期逐项核对金额，找出三个环节同时算错的问题。

## 本地试跑

需要 Node.js 24 或更高版本、npm 和 Git。浏览器演示需要 Chrome 或 Chromium。影响分析、独立接口测试和数据库校验可以脱离浏览器运行。

```sh
npm ci --ignore-scripts
npm run demo
```

演示会把[示例商店](examples/shop)复制到临时 Git 仓库，先引入满减边界错误，再恢复正确实现，前后执行同样的五条用例。整个过程只使用本地 HTTP 服务、SQLite 和无头 Chrome，不调用 Codex 或 Skydive。

| 示例用例 | 引入错误后 | 恢复正确实现后 |
| --- | --- | --- |
| 满减门槛处的计价单测 | 失败 | 通过 |
| 订单接口和数据库中的实付金额 | 失败 | 通过 |
| 拒绝非法数量且不写入订单 | 通过 | 通过 |
| 未满额时保持原价 | 通过 | 通过 |
| 购物车显示与报价接口 | 失败 | 通过 |

打开 `dist/demo/<运行编号>/report.html` 可对比两轮结果。命令行提示和报告目前使用中文。

只想验证后端时，在 FlowCheck 仓库运行下面的命令。它会启动并关闭示例服务，在示例商店的本地 SQLite 文件中写入测试订单。

```sh
node bin/flowcheck.mjs test --root examples/shop --case checkout,reject,control --start --writes
```

## 在自己的项目里使用

1. 在 FlowCheck 仓库运行 `npm ci --ignore-scripts`。可以直接使用 `node /path/to/flowcheck/bin/flowcheck.mjs`，也可以在该目录运行 `npm link` 获得 `flowcheck` 命令。
2. 切换到被测项目的 Git 根目录，运行 `flowcheck impact` 查看改动和依赖链。此命令无需配置文件，也不会启动应用。
3. 在同一目录创建 `flowcheck.json`，根据实际业务约定填写预期。可参考[完整配置](examples/shop/flowcheck.json)、[JSON Schema](schemas/flowcheck.schema.json) 和[用例说明](docs/cases.md)。
4. 将 `.flowcheck/`、本地数据库和凭据文件加入被测项目的 `.gitignore`。先用 `flowcheck plan` 查看选中了哪些用例及原因，再运行 `flowcheck test`。

假设你的服务提供 `GET /api/quote`，下面的用例会检查两件商品的报价。使用时按项目修改地址、路径和预期值。

```json
{
  "baseUrl": "http://127.0.0.1:3000",
  "cases": [
    {
      "id": "amount",
      "name": "两件商品享受满减",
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

## 常用命令

| 目标 | 命令 |
| --- | --- |
| 追踪本地改动 | `flowcheck impact` |
| 对比指定分支或提交 | `flowcheck impact --base main --json` |
| 预览指定文件关联的用例 | `flowcheck plan --files api/pricing.py,web/cart.ts` |
| 运行受影响用例 | `flowcheck test` |
| 检查整页和关联接口 | `flowcheck test --page /orders --ui headless` |
| 单独运行指定用例 | `flowcheck test --case amount,orderLookup` |
| 运行全部登记用例 | `flowcheck test --all --ui headless --project-tests --writes` |
| 启动配置中的本机服务 | 追加 `--start` |
| 在 Mac 上使用 Skydive | 先运行 `flowcheck doctor`，再明确选择 `--ui skydive` |
| 按原计划复测 | `flowcheck retest --run <运行编号>` 并沿用原目标、驱动和执行参数 |
| 让 Codex CLI 尝试修复并复测一次 | `flowcheck test --fix` 并提供所需执行参数 |

## 如何判断影响范围

FlowCheck 默认检查已暂存、未暂存和未跟踪的文件。工作区干净时，分析最近一次提交。为追踪已删除或改名的路由，分析器也会读取变更文件的旧版本。

分析器识别常见的 JavaScript 和 TypeScript 导入、Vue 页面、HTTP 客户端调用、Node 路由、Python 导入、FastAPI 与 Flask 装饰器、Java 类引用、Spring MVC 映射、SQL 及常见 ORM 表名。文件级静态分析可能漏掉动态路由、反射和跨仓库依赖。可以用 `covers` 补充项目特有的关联规则。

默认按关联文件、接口和表名匹配用例。用 `always: true` 保留对照用例。遇到共享入口变更、达到扫描上限或缺少可靠映射时，可能扩大到全部登记用例。最多扫描 4,000 个文件，合计约 30 MB，单个文件最多 500 KB，旧版本最多读取 120 个文件。请查看计划中列出的覆盖缺口。

`--page` 选中该页面登记的用例、使用相同方法和路径的独立接口测试，以及固定对照用例。`--all` 运行整份清单。业务预期和测试数据需要根据实际项目提供。

## 执行与报告

- **接口与数据库** · 可以从 JSON 响应中提取订单 ID，再用它只读校验 SQLite、PostgreSQL 或 MySQL 中的记录。通过配置指定的环境变量提供凭据。仅在数据可恢复或可丢弃的测试环境启用 `--writes`。
- **项目命令与桌面操作** · `--start` 和 `--project-tests` 会执行项目中配置的命令，仅在可信项目启用。`--ui skydive` 会占用 Mac 的前台桌面并消耗 Skydive 额度。网页操作可能改变服务端数据。
- **自动修复** · `--fix` 允许已登录的 Codex CLI 修改项目并复测一次。写请求和页面用例必须声明 `replayable: true` 才能复测。请审阅代码差异，并确认服务加载了修复。详见 [Codex 接入说明](docs/codex.md)。
- **测试证据** · 每轮在 `.flowcheck/runs/<运行编号>/` 生成 `report.html` 和 `report.json`。断言失败时额外生成 `repair.md`。可用 `--json` 获取机器可读的输出。

| 退出码 | 含义 |
| --- | --- |
| `0` | 本轮选中用例全部通过 |
| `1` | 至少有一项断言失败 |
| `2` | 配置错误、没有用例，或执行不完整且没有断言失败 |

## 开发验证

```sh
npm run format:check
npm run check
npm run test:browser
npm run demo
```

[GitHub Actions 工作流](.github/workflows/ci.yml)运行 Linux 和浏览器测试，启动临时 PostgreSQL 和 MySQL 服务，并在 macOS 上静态检查桥接代码。工作流不调用模型，也不控制桌面。`npm run test:services` 仅供独立的本地测试库使用。集成测试会创建并清理自己的临时表，实际的数据库校验器只执行只读查询。
