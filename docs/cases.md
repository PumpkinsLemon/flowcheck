# 业务用例与边界

[回到首页](../README.zh-CN.md) · [English CLI guide](guide.md) · [在线演示](https://pumpkinslemon.github.io/flowcheck/zh/)

## 第一条用例

在被测项目的 Git 根目录创建 `flowcheck.json`。下面的独立例子假设已有服务在 3000 端口提供 `GET /api/quote`。按实际业务修改路径和预期金额。内置商店使用 POST，有[单独的测试清单](../examples/shop/flowcheck.json)。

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

| 目标 | 命令 |
| --- | --- |
| 与分支或提交对比 | `flowcheck impact --base main --json` |
| 预览指定文件影响 | `flowcheck plan --files api/pricing.py,web/cart.ts` |
| 检查选择原因 | `flowcheck plan` |
| 跑受影响的用例 | `flowcheck test` |
| 单独运行指定用例 | `flowcheck test --case amount` |
| 跑整页和关联接口 | `flowcheck test --page /orders --ui headless` |
| 跑全部登记用例 | `flowcheck test --all --ui headless --project-tests --writes` |
| 原计划复测 | `flowcheck retest --run <运行编号>` 并沿用首次执行参数 |

默认包含已暂存、未暂存和未跟踪的文件，工作区干净时分析最近一次提交。最多扫描 4,000 个文件，总计约 30 MB，每个文件 500 KB，最多比对 120 份旧文件。扫描受限时请看计划中的提示。运行结果可通过 `--json` 读取。退出码 0 表示通过，1 表示断言失败，2 表示配置错误或执行不完整且没有断言失败。

每条用例包含唯一的 `id`、显示名称 `name` 和有序的 `steps`。步骤共享本用例内的变量，不跨用例共享响应。`{{runId}}` 每次执行每条用例都会生成新的随机标识，适合作为测试数据的关联键。

## 独立接口与落库结果

下面的步骤可以加入同一个用例。对创建请求，既验证接口响应数值，又用独立的业务预期核实数据库值。避免只验证两个结果相等而两者同时出错。

```json
{
  "id": "order",
  "name": "生成订单并检查金额",
  "replayable": true,
  "steps": [
    {
      "type": "http", "method": "POST", "path": "/api/orders",
      "headersFromEnv": {"Authorization":"FLOWCHECK_TEST_AUTH"},
      "json": {"quantity":2, "key":"{{runId}}"},
      "expect": {"status":201, "fields":{"amount":80, "id":{"op":"exists"}}},
      "save": {"orderId":"id"}
    },
    {
      "type":"db", "database":"shop", "table":"orders",
      "where":{"id":"{{orderId}}", "request_key":"{{runId}}"},
      "expect":{"count":1,"row":{"amount":80}}, "waitMs":1500
    }
  ]
}
```

- 独立 HTTP 步骤支持 GET、HEAD、OPTIONS、POST、PUT、PATCH、DELETE，支持 `query` 和 `json`，以及通过 `headersFromEnv` 从以 `FLOWCHECK_` 开头的环境变量读取完整头部值。默认超时 8 秒，可用 `timeoutMs` 调整。不跟随重定向，不因异常自动重复请求。检查响应 JSON 时最大读取 1 MiB。
- `expect.status` 必填。`expect.maxMs` 可限制总耗时。`fields` 的点路径支持数组下标，如 `items.0.id`。字面量严格比较类型，操作符支持 `eq`、`exists`、`contains`、`gte` 和 `lte`。只有 `exists` 省略 `value`。金额建议使用整数最小货币单位，注意 PostgreSQL 和 MySQL 驱动可能以字符串返回大整数或 DECIMAL。
- `save` 只提取字符串、数字或布尔值。独立占位符保持类型，拼接路径会对变量进行 URL 编码。变量名不能重复。不要把认证信息写入 URL、名称、断言或详情。
- 配置 `baseUrl` 为测试服务的源，包括协议和端口。可用 `--url` 覆盖。非本机服务还要显式传 `--allow-origin https://qa.example.com`。远程凭据请求必须用 HTTPS。对合法的错误分支直接断言预期状态，如 422，再用查询检查没有错误写入。

在 `flowcheck.json` 顶层选择所用数据库。按需配置其中一个即可。

```json
{
  "databases": {
    "shop": {"driver":"sqlite", "file":"tmp/shop.sqlite"},
    "ordersPg": {"driver":"postgres", "urlEnv":"FLOWCHECK_POSTGRES"},
    "ordersMy": {"driver":"mysql", "urlEnv":"FLOWCHECK_MYSQL"}
  }
}
```

- SQLite 打开被测项目中的已有文件，启用只读和 query_only。PostgreSQL 和 MySQL 通过环境变量提供包含用户名、库名的连接 URL，只接受常规主机、端口和库名，禁止附加查询参数。可用 `socketEnv` 指向本机 Unix 套接字环境变量，PostgreSQL 填套接字所在目录，MySQL 填套接字文件路径。
- 如需通过本地 TCP 连接 MySQL，可在连接变量名后追加 `_SERVER_PUBLIC_KEY`，提供通过可信渠道取得的服务端 PEM 公钥正文。例如连接使用 `FLOWCHECK_MYSQL` 时，对应公钥变量是 `FLOWCHECK_MYSQL_SERVER_PUBLIC_KEY`。CI 直接从它启动的临时服务容器读取公钥。远程数据库仍要求 TLS。
- 推荐使用仅能查询所需测试表的专用账号。外部数据库要求 `--allow-db-host host:port` 精确匹配，开启 TLS 证书验证。本地测试账号和系统凭据不写入仓库。
- 表名与列名仅允许字母、数字、下划线且不以数字开头，最多 64 字符。`where` 仅支持相等和 NULL 条件，多项以 AND 连接。值绑定到参数，不能填写原始 SQL。`count` 必填，涉及 `row` 或 `save` 时必须指定 1，发现重复行即失败。`count:0` 可验证未落库或删除完成。
- `waitMs` 可在短时间内重新查询直到符合预期，适合异步落库。只重复读取数据库，不重发业务请求。数据库只读约束仅适用于检查步骤，HTTP 写入和项目自身操作仍然会产生副作用。

## 页面和项目测试

`web` 步骤在专用 Chrome 配置里加载单个页面。`action` 给 Skydive 讲明用户动作。无头模式使用 `click` 中的 CSS 选择器，逐个模拟真实点击。复杂表单等任务应使用已授权的 Skydive 或项目现有端到端测试，避免将无头点击等同于任意自然语言操作。

- `ui` 支持 `visible`、`absent`、`text`、`contains`、`value` 和 `checked`，仅检查主文档。元素使用唯一选择器。`api` 是同页流量检查，按方法、路径、源和阶段匹配。阶段默认 `action`，页面首次可信输入之前的请求要用 `load`。请求次数可限定，字段来源有 `query`、`request` 和 `response`，具体格式见 [购物车示例](../examples/shop/flowcheck.json)。纯前端操作可提供 `uiOnlyReason` 省略接口规则。
- 无头测试使用 `--ui headless`。真实桌面使用 `--ui skydive`，依赖 macOS、Chrome、Apple 命令行工具和 ChatGPT 桌面端内置的 Skydive。先完成 [Skydive 设置](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows)，切到键盘输入模式，收起私人窗口，保持桌面空闲。真实操作占用桌面和账号额度。该桥接依赖辅助功能控件，应用更新可能影响识别。终止时还需确认 Skydive 客户端停止。
- 配置的页面操作可以改变服务端数据，`--writes` 只能检查已声明的写请求，无法阻止网页自身所有副作用。务必使用隔离测试数据和账户。每条页面步骤使用新的 Chrome 配置，不借用日常登录态。
- `test` 步骤用 `argv` 指定现有项目命令，例如 `["python3","-m","pytest","tests/test_orders.py"]`、`["mvn","-q","-Dtest=OrderServiceTest","test"]` 或 `["node","--test","test/order.mjs"]`。返回码 0 表示该命令通过。必须显式选择 `--project-tests`。工具不会保存原始进程输出，可在项目中单独运行该命令继续定位。
- 服务已启动时无需 `--start`。配置 `service.argv` 与 `service.ready` 后，可在每轮启动一个本机测试进程并等待健康检查。该进程会收到 `FLOWCHECK_PORT`，需保持前台运行。工具只清理自己启动的测试进程，不操作已有的后台服务。
