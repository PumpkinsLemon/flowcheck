# FlowCheck

从 Git 改动找到可能受影响的业务，再把项目测试、HTTP 请求、数据库记录和页面结果放进同一份回归报告。可单独运行，也可把失败证据交给 Codex 修复。

例如，后端把满减条件从 `>= 100` 改成 `> 100`。接口仍然可能返回 201，购物车也会提示成功。示例项目同时检查应付金额、订单落库记录和页面显示，能发现三处金额都从 80 变成了 100。

## 本地试跑

需要 Node.js 24、npm、Git。页面测试使用 Chrome 或 Chromium。独立接口、数据库检查和影响分析无需打开浏览器。

```sh
npm ci --ignore-scripts
npm run demo
```

演示会复制 [示例商店](examples/shop) 到临时 Git 仓库，预置一个金额边界错误，运行五条测试，恢复正确实现并复测。示例只使用本机 HTTP 服务、临时 SQLite 和无头 Chrome。报告保存到 `dist/demo/<运行编号>/`。演示不会调用 Codex 或 Skydive。

只想验证后端时，在本仓库运行下面的命令。它会启动并关闭示例服务，在示例目录创建测试订单数据。

```sh
node bin/flowcheck.mjs test --root examples/shop --case checkout,reject,control --start --writes
```

## 在自己的项目里使用

1. 在 FlowCheck 仓库运行 `npm ci --ignore-scripts`。可以使用 `node /path/to/flowcheck/bin/flowcheck.mjs`，也可在可信环境中使用 `npm link` 获得 `flowcheck` 命令。
2. 切换到被测项目的 Git 根目录。先运行 `flowcheck impact` 查看文件、接口、表和依赖链。这个命令无需配置，也不会运行项目脚本。
3. 根据业务预期编写 `flowcheck.json`。从一条独立接口用例开始，再加入数据库或页面步骤。可参考 [完整配置](examples/shop/flowcheck.json)、[JSON Schema](schemas/flowcheck.schema.json) 和 [用例说明](docs/cases.md)。
4. 将 `.flowcheck/`、本地数据库文件和凭据文件加入被测项目的 `.gitignore`。运行 `flowcheck plan` 审阅命中原因，确认测试站、测试数据和操作权限后执行。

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
          "type": "http", "method": "GET",
          "path": "/api/quote", "query": {"quantity": 2},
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
| 追踪当前工作区改动 | `flowcheck impact` |
| 对比指定分支 | `flowcheck impact --base main --json` |
| 只看部分变更 | `flowcheck plan --files api/pricing.py,web/cart.ts` |
| 运行受影响用例 | `flowcheck test` |
| 跑整页和相关接口 | `flowcheck test --page /orders --ui headless` |
| 独立执行某些业务流程 | `flowcheck test --case amount,orderLookup` |
| 跑全部登记用例 | `flowcheck test --all --ui headless --project-tests --writes` |
| 允许启动配置中的本机服务 | 追加 `--start` |
| Mac 上真实桌面操作 | `flowcheck doctor` 后明确选择 `--ui skydive` |
| 修复后按原计划复测 | `flowcheck retest --run <编号>` 并沿用原目标、驱动和执行参数 |
| 允许 Codex CLI 尝试修复一次并复测 | `flowcheck test --fix` 并提供所需执行参数 |

### 如何判断影响范围

- 默认比较暂存、未暂存和未跟踪文件。工作区干净时对比最近一次提交。提供 `--base` 时以指定提交或分支为基准，提供 `--files` 时用仓库相对路径。分析变更前后的代码，保留删除、改名路由的线索。
- 支持常见的 JavaScript / TypeScript 导入、Vue 页面、fetch 与 HTTP 客户端调用、Node 路由、Python 导入和 FastAPI / Flask 装饰器、Java 类引用及 Spring MVC 映射、SQL 表引用和常见 ORM 表名。使用文件级启发式规则，可能扩大范围，也可能漏掉动态路由、跨仓库依赖、反射或运行时拼接。用 `covers` 补充项目规则。
- 默认用关联文件、接口和表名匹配已登记用例。`always: true` 保留对照路径。遇到共享入口变更、扫描上限或没有可靠映射时扩大到全部已登记用例。单个文件最多扫描 500 KB，总计最多 4,000 个文件、约 30 MB，旧版文件最多 120 个。特殊情况会给出提示。
- `--page` 匹配已登记页面及使用相同方法和路径的独立接口用例，并包含固定对照。`--all` 运行整份清单。动态发现的候选页面仍需要可验证的操作和业务预期。

### 执行与报告

- 每轮产生 `.flowcheck/runs/<编号>/report.html` 和 `report.json`。断言失败还会生成 `repair.md`。只在可信项目使用 `--start` 和 `--project-tests`，因为这两项会执行配置的命令。测试写请求要用 `--writes`，仅在可恢复的测试环境中启用。
- 退出码 `0` 表示本轮选中用例通过，`1` 表示至少有一项业务断言失败，`2` 表示配置不正确、没有用例或存在受阻项且无断言失败。若有未覆盖提示，报告会单独列出。`--json` 便于 CI 和其他工具读取。
- `--fix` 是可选适配。默认命令不调用模型、不修改业务源码。在 [Codex 接入说明](docs/codex.md) 里查看当前会话协作、独立 CLI 修复及后续 MCP 方案。
- 这是本地开发仓库，尚未发布到 npm 或 GitHub。`.github/workflows/ci.yml` 配置了 Linux、无头 Chrome、临时 PostgreSQL / MySQL 服务和 macOS 桥接静态检查。工作流不会申请桌面控制，也不会调用模型。

## 开发验证

```sh
npm run check
npm run test:browser
npm run demo
```

`npm run test:services` 仅供独立的本地空测试库使用，具体参数见 [CI 工作流](.github/workflows/ci.yml)。测试夹具创建并清理自己的随机表。实际校验器只执行只读查询。运行时无须为 FlowCheck 单独部署后端。
