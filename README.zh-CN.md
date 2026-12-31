# FlowCheck

**Skydive 自动测页面，Codex 自动修代码，FlowCheck 按原用例再测一遍。**

[**在 Mac 上实机试跑 ↗**](https://pumpkinslemon.github.io/flowcheck/zh/#live) · [查看样例回放](https://pumpkinslemon.github.io/flowcheck/zh/#replay) · [English](README.md) · [接入指南](docs/codex.md) · [CI](https://github.com/PumpkinsLemon/flowcheck/actions/workflows/ci.yml)

[![流程示意。Skydive 点击重新计价，Codex 修复满减条件，FlowCheck 按原来的页面、接口和数据库断言复测。](docs/assets/flowcheck-zh.png)](https://pumpkinslemon.github.io/flowcheck/zh/)

## 从点出问题，到验证修复

1. **Skydive 操作页面。** FlowCheck 从 Git 改动中选出关联用例，交给 Skydive 在 Chrome 里点击。执行时同步核对页面和网络请求，同一份计划还能跑单测、独立调用接口、检查数据库记录。
2. **Codex 根据证据改代码。** 开启 `--fix` 后，确认断言失败就把预期值、实际结果和关联文件交给 Codex CLI，自动尝试修复一次。遇到执行受阻或步骤未跑完，会保留现场并停下。
3. **FlowCheck 复测原用例。** 重启由它管理的服务，再让 Skydive 执行同样的页面操作，用原来的断言检查结果。两轮证据放在一起，没修好的用例仍然显示失败。

## 在 Mac 上试跑 Skydive + Codex

准备 Node.js 24+、npm、Git、Chrome、Swift，完成 [Skydive 设置](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows)并切换到键盘输入模式，登录 [Codex CLI](https://developers.openai.com/codex/cli/)。[实机演示](scripts/skydive.mjs)会新建一份带计价错误的独立商店副本。

```sh
git clone --depth 1 https://github.com/PumpkinsLemon/flowcheck.git
cd flowcheck
npm ci --ignore-scripts
npm run demo:skydive -- --check --lang zh
npm run demo:skydive -- --lang zh
```

`--check` 只检查环境。实机演示中输入 `RUN` 才会授权操作前台桌面、消耗账号额度并修改示例代码。请收起私人窗口、保持键鼠空闲。商店副本和测试报告保留在 `dist/skydive/`，可以检查实际改动和复测结果。

已有测试清单的项目可使用 `flowcheck test --ui skydive --fix`。需要启动服务、运行项目命令或写入测试数据时，先阅读[执行参数和复测条件](docs/codex.md)。

## 不接管桌面，先看一次回归结果

[在线回放](https://pumpkinslemon.github.io/flowcheck/zh/#replay)展示的是 CI 用无头 Chrome 跑出的两轮证据，由脚本恢复正确代码。它能演示断言怎样发现问题，未调用 Skydive 或 Codex。

把满减条件从 `subtotal >= 100` 改成 `subtotal > 100`。两件单价 50 元的商品刚好满 100，应该减 20。下单接口返回 201，再查一遍订单，接口金额和数据库也完全一致。**它们都算成了 100 元。**

| 同一笔测试订单 | 业务预期 | 故障版 | 修复版 |
| --- | --- | --- | --- |
| `POST /api/orders` | 201 | 201 | 201 |
| 响应字段 `amount` | 80 元 | **100 元** | 80 元 |
| 数据库 `orders.amount` | 80 元 | **100 元** | 80 元 |
| 购物车是否显示 ¥80 | 是 | **否** | 是 |

[展开两轮测试的证据](https://pumpkinslemon.github.io/flowcheck/zh/#cases)，或直接看[计价函数](examples/shop/api/pricing.mjs)。你在测试清单里写明正确结果，FlowCheck 根据改动选择相关用例并验证。

### 本地复现这份回放

完成上面的克隆和依赖安装后，运行 `npm run demo:api -- --lang zh`，无需浏览器即可复现后端测试从 **2/4 到 4/4** 的变化。运行 `npm run demo -- --lang zh` 会加入无头 Chrome，完整结果从 **2/5 变为 5/5**。打开终端输出的 `index.html` 可比较两轮结果。两种回放都无需 AI 账号。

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
