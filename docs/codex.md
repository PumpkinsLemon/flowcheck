# 用 Skydive 测试，用 Codex 修复，再按原用例复测

在 Mac 上，FlowCheck 可以让 Skydive 实际操作网页，把失败证据交给 Codex CLI，再重启测试服务并让 Skydive 重复原操作。配置和报告都留在本地，调用 Skydive 和 Codex 时会使用相应服务及账号额度。无需安装额外插件。

## 第一次试跑

按[首页](../README.zh-CN.md)安装依赖，配置好 Chrome、Swift、Skydive 键盘模式与 Codex CLI 登录后，先用 `npm run demo:skydive -- --check` 检查环境。它不发送桌面任务，也不代表完整流程已经跑通。

在终端运行 `npm run demo:skydive -- --lang zh` 并确认 `RUN`。程序会在 `dist/skydive/` 下创建一个独立的 Git 项目。它只在示例副本中引入一个边界错误。Skydive 需要看到屏幕，请收起私人窗口，保持前台空闲。要中断桌面任务时请在 Skydive 客户端停止。

如果触发修复，先对照副本中的 `.flowcheck/pricing.before.mjs` 和 `api/pricing.mjs`，再打开输出的报告核对第二轮。没有第二轮时查看阻塞原因。实机路径没有脚本兜底，不会自动换成无头浏览器，结果取决于模型和实际环境。

## 在自己的项目里自动修复

准备好 [flowcheck.json](cases.md) 后先执行 `flowcheck plan`。如果测试站已经运行且选中的用例不需要额外权限，执行 `flowcheck test --ui skydive --fix`。下面的完整命令还授权 FlowCheck 启动配置中的本机服务、运行项目测试命令和提交测试写请求。

请在可信项目和隔离数据上使用支持 `exec`、`--ephemeral`、`--no-subagents` 与 `--sandbox workspace-write` 的 [Codex CLI](https://developers.openai.com/codex/noninteractive/)。

```sh
flowcheck test --ui skydive --fix --start --project-tests --writes
```

## 在现有会话中协作

在项目里将下面这段话交给能读取工程和运行 CLI 的 Codex。按需提供 FlowCheck 路径和已授权测试范围。

> 先用 flowcheck impact --json 分析我本次的代码修改，结合路由、接口、表和已有用例补齐可能遗漏的业务。用 flowcheck plan 说明覆盖范围。优先测试项目单测、独立接口、数据库结果以及受影响的页面。使用隔离测试数据。根据失败证据修复根因，保留原有修改，重启测试服务后用原运行编号复测。不要更改预期来消除失败。给我首轮失败、修复和未覆盖项。

若项目还没有 `flowcheck.json`，先用 `impact` 找到候选范围，再由开发者或 Codex 根据真实业务契约编写执行清单。不要从有故障的现状推测正确答案。

失败时打开 `.flowcheck/runs/<编号>/repair.md`，修改被测项目后执行 `flowcheck retest --run <编号>`。复测时沿用首轮测试地址、页面驱动和执行授权。报告保留首轮证据。用例选择及配置摘要会核对，变更测试清单后需要新建计划。不同轮次有独立的测试数据关联键。

## 自动修复的执行条件

1. 按变更选取测试。只有确认失败且没有受阻或未执行步骤时才进入自动修复。
2. 只在本次指定 `--fix` 时启动 Codex 子进程，工作目录是被测项目。提示包含失败用例、断言摘要和代码路径。进程能编辑项目并消耗账号额度，不向它传递 `FLOWCHECK_` 前缀的环境变量。不要在不信任的仓库或含敏感数据的工作目录开启。
3. 写请求和页面用例必须声明 `replayable: true` 才可重复执行。声明前要确认数据隔离和幂等性。自动修复只尝试一轮，复用原选中的全部用例。手动复测最多累积三轮。旧报告、业务数据和用户改动不会自动回滚。
4. 首轮使用 `--start` 时复测会重启测试服务。外部常驻服务需要可靠热更新，否则应在人工重启后用 `retest`。用例配置校验无法识别一切项目内改动，仍须审阅代码差异，尤其是测试文件。
5. 调用失败、计划改变、运行中断或条件不具备时保留报告，不会把未完成步骤算作通过。使用宿主会话修复时不要同时开启 `--fix`，避免两套流程同时修改工程。

在 CI 中可改用 `--ui headless`，按选择器点击。公开样例的 `npm run demo` 则通过脚本恢复正确实现，专门用于可重复的报告回放。
