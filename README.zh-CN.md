# FlowCheck

**从 Git 改动找出该回归的功能，一次核对页面显示、接口返回和数据库记录。**

[**打开中文交互演示 ↗**](https://pumpkinslemon.github.io/flowcheck/zh/) · [English](README.md) · [用例源码](examples/shop/flowcheck.json) · [配置指南](docs/cases.md) · [CI](https://github.com/PumpkinsLemon/flowcheck/actions/workflows/ci.yml)

[![FlowCheck 示例。下单接口返回 201，少写一个等号让顾客多付 20 元。修复前通过 2 条用例，修复后 5 条全部通过。](docs/assets/flowcheck-zh.png)](https://pumpkinslemon.github.io/flowcheck/zh/)

## 接口成功，为什么订单金额还是错的？

把满减条件从 `subtotal >= 100` 改成 `subtotal > 100`。两件单价 50 元的商品刚好满 100，应该减 20。下单接口返回 201，再查一遍订单，接口金额和数据库也完全一致。**它们都算成了 100 元。**

| 同一笔测试订单 | 业务预期 | 故障版 | 修复版 |
| --- | --- | --- | --- |
| `POST /api/orders` | 201 | 201 | 201 |
| 响应字段 `amount` | 80 元 | **100 元** | 80 元 |
| 数据库 `orders.amount` | 80 元 | **100 元** | 80 元 |
| 购物车是否显示 ¥80 | 是 | **否** | 是 |

[展开两轮测试的证据](https://pumpkinslemon.github.io/flowcheck/zh/#cases)，或直接看[计价函数](examples/shop/api/pricing.mjs)。你在测试清单里写明正确结果，FlowCheck 根据改动选择相关用例并验证。

## 在本机复现

准备 Node.js 24 及以上版本、Git 和 npm。先跑单测、独立 HTTP 请求和 SQLite 校验，不需要浏览器、Docker 或 AI 账号。

```sh
git clone --depth 1 https://github.com/PumpkinsLemon/flowcheck.git
cd flowcheck
npm ci --ignore-scripts
npm run demo:api -- --lang zh
```

**首轮出现失败是预期结果。** 演示在临时商店里引入错误，再恢复原来的计价规则。后端用例从 **2/4 通过变为 4/4 通过**。如果已安装 Chrome 或 Chromium，还可以加上购物车点击和同一标签页发出的报价请求。

```sh
npm run demo -- --lang zh
```

完整版从 **2/5 通过变为 5/5 通过**。打开终端输出的 `index.html` 就能切换两轮结果和中英文界面。详细报告和失败记录在 `dist/demo/<运行编号>/`。两种演示都不调用 Codex，也不接管你的桌面。

## 分析自己的项目

在 FlowCheck 目录下，把下面的路径换成被测项目的 Git 根目录。**分析影响范围无需配置**，也不会运行被测项目的脚本。

```sh
node bin/flowcheck.mjs impact --root /path/to/your/repo
```

| 阶段 | FlowCheck 做什么 |
| --- | --- |
| **追踪影响** | 对照改动前后的代码，沿导入关系、接口路径和表名查找调用方。 |
| **选择用例** | 按文件、接口和表名匹配 `flowcheck.json`。用 `always: true` 保留对照用例，或用 `--page` 测指定页面及关联接口。 |
| **逐层核对** | 跑已有单测，独立发 HTTP 请求，提取订单 ID 只读查库，或同时检查页面交互与它触发的网络请求。 |
| **按原计划复测** | 修复后复用首轮选中的用例，在同一份报告里对比前后结果。清单、目标地址或浏览器驱动改变时需要新建计划。 |

如果想直接用 `flowcheck` 命令，在本仓库执行 `npm link`，然后切换到自己的项目。参考[完整示例](examples/shop/flowcheck.json)、[配置结构](schemas/flowcheck.schema.json)和[用例指南](docs/cases.md)编写 `flowcheck.json`。

```sh
flowcheck plan
flowcheck test --case amount
```

修复后，用终端输出的运行编号执行 `flowcheck retest --run <运行编号>`，并沿用首次执行参数。

### 适用范围与限制

- **代码分析** · 支持 JavaScript、TypeScript、Vue、Node 常见写法，Python 导入和 FastAPI、Flask 路由，以及 Java 类引用和 Spring MVC 映射。文件级分析可能漏掉动态路由、反射和跨仓库调用。可用 `covers` 补充关联，必要时扩大到全部登记用例。
- **数据库** · 支持 SQLite、PostgreSQL 和 MySQL。校验器只执行参数化读取。接口请求和页面操作仍可能改变数据，请使用可复位的测试环境。
- **页面测试** · 使用无头 Chrome 重现点击，也可在 macOS 上明确授权 Skydive 操作前台。常规命令提示和详细报告目前使用中文，示例商店回放支持中英文。
- **Codex** · 可选。可以自己阅读 `repair.md` 并修复，也可以通过 `--fix` 让 Codex CLI 尝试修复一次。使用前请阅读[权限与复测条件](docs/codex.md)。

每次运行都会在 `.flowcheck/runs/<运行编号>/` 生成 `report.html` 和 `report.json`，断言失败时额外生成 `repair.md`。建议将 `.flowcheck/` 加入被测项目的 `.gitignore`。

## 开发验证

```sh
npm run format:check
npm run check
npm run test:browser
```

[GitHub Actions](.github/workflows/ci.yml) 还会在临时容器中验证 PostgreSQL 和 MySQL，并对 Mac 桥接代码做静态检查。GitHub Pages 只发布内置商店的回放。发现漏掉的依赖或异常结果，欢迎[提交最小复现](https://github.com/PumpkinsLemon/flowcheck/issues/new)，请移除凭据和私人数据。
