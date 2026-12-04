# DSH Alpha.3 侧栏扩展验收

上游锁定 `dsh-v0.2.3-alpha.3`，提交 `841f76d3c51966375ebed9b25512ebce4ac02079`。盘点以 `packages/util/official-bundles/src/bundles.ts`、`packages/experimental` 的运行时注册和组合包声明为准。实验终端组合通过核心终端页和输入区状态接入。Office 组合向文件预览的子插槽注入原生视图和操作。

| 官方扩展 | Alpha.3 接入点 | Windows 必测流程 |
| --- | --- | --- |
| `@deepseek-ai/dsh-client-ui-sidechat` | `/side`、`sidechat`、`dsh-resource://sidechat/session/`、`sidechat.conversation` | 有已完成轮次的对话创建分支、继续收发、切换普通模式会话期间等待分支结果、关闭和重绑时丢弃结果 |
| `@deepseek-ai/dsh-timeline` | `/timeline`、`timeline`、`conversation.input.dock`、`tool.call.toolview` 的 `timeline_tasks` | 从命令、进度条和任务卡片打开，定位对应任务，打开子报告，验证确认、暂停和恢复 |
| `@deepseek-ai/dsh-office-frame-forwarding-bundle` | `@deepseek-ai/dsh-client-ui-office-frame-forwarding`、`sidebar.right.tab.document.office.native` 和 `.action` | 文件入口打开，验证缩放、选择、放映和原版回退 |
| `@deepseek-ai/dsh-experimental-forge-bundle` | `@deepseek-ai/dsh-experimental-client-ui-forge` 的 `change-requests`、`forge.local` 和 `forge-changes` | 检出差异、变更请求差异、按文件定位，与变更审查的资源和目录隔离 |
| `@deepseek-ai/dsh-experimental-inspector-profile` 中的 `@deepseek-ai/dsh-experimental-session-inspector` | `session-inspector-log`、会话日志和对话节点模型、对话内定位和反查 | 日志、分组、节点详情、同会话多区域正反向定位 |
| `@deepseek-ai/dsh-experimental-terminal-bundle` | `@deepseek-ai/dsh-tool-terminal`、`@deepseek-ai/dsh-terminal`、`@deepseek-ai/dsh-terminal-panel`，以及核心 `terminal` 类型 | Agent 终端打开和接管，独立关闭多实例，验证授权和进程保留 |

社区验收对象为 `nubeslove/dsh-web-preview` 的 `0.1.0` 源包。注册 ID 为 `dsh-web-preview`，类型为 `web-preview`，正文直接同步调用 `sidebarRight.openResource`。npm 上同名的 `1.1.2` 来自 `qoqpqpq/dsh-web-preview`，使用 `conversation.view`，是另一份插件。反向验收对象为普通侧栏中的 Bay 功能指南和 Agent 轨迹。

## 通用兼容规则

- 兼容内页的选择菜单复用当前生效的 DSH 入口图标。已打开的页签优先显示 DSH 注册的原生标题和其中的图标。扩展未提供入口图标时使用 DSH 指南的默认立方体图标。反向接入的 Bay 内页在两个模式中使用同一个 Bay 图标。
- 工作台从 DSH 当前生效的类型、正文和标题插槽发现页面。官方清单用于验收。只提供子插槽的增强随宿主页面加载。通过来源和兼容性核验的侧栏内页跟随 DSH 插件管理启停。用户可以将指定内页设为仅在 DSH 侧栏使用，已有停用设置继续生效。直接注册 Bay 内页的扩展仍按其 Workbench 声明和许可挂载。
- 页面按 DSH 的单实例／多实例声明开页，资源按地址匹配。重复打开同一实例更新导航参数，不改变原实现身份。Alpha.3 未声明通用的无会话能力，未知绑定要求按会话型处理。
- Bay 内页可在现有声明里设置 `presentation.sidebar: true`，由 Bay 从已授权目录生成原版侧栏入口。原版正文复用同一内页注册，使用普通侧栏的会话、页签状态和动作。工作区绑定仍由工作台提供。资源型内页按声明匹配地址，原版已有的资源实现优先。
- 普通侧栏和工作台复用正文，但分别向其提供 `useTabInfo().tab.actions`。异步操作沿用发起时取得的动作，关闭或重绑后丢弃；不按焦点或当前会话推断。直接调用全局侧栏的插件不自动获得这项能力，网页预览的旧同步调用仅在约定正文和资源类型内转发。

## Windows 隔离桌面记录

截至 2026-12-03，R13 已安装到 Windows 隔离桌面，不是正式兼容版。启动后恢复了既有侧栏对话和会话数据诊断；原样安装的社区网页预览从无会话区域打开本地测试网页，正文实际加载。切换原版左侧会话后，工作台中的网页和既有分支对话都保持原样；这不等同于等待新分支结果时的并发验收。R13 的 `pnpm verify` 通过（186 个文件，1,258 项测试）。

下表保留 R12 记录，区分已走通的交互和仍需验证的主要流程。

| 入口 | 已验证 | 未通过或待验证 |
| --- | --- | --- |
| 侧栏对话 | 工作台 `/side` 创建分支，使用 Mock 模型在分支继续收发 | 等待分支期间切换普通会话；关闭或重绑后的迟到回执需做桌面对照 |
| 时间线 | `/timeline` 开页；将官方 checkpoint 放到测试项目后，从命令导入并打开正确的树；在报告页切回对话后，进度条再次打开所属区域的同一任务树，不弹出浮动工作区 | 任务卡片、子报告、确认、暂停、恢复；官方首次建树仍观察普通侧栏挂载会话，工作台模式下的自动展开归属未验收 |
| Office | 会话文件树打开 PPTX；未加载原生组件时渲染 PDF 回退；构建原生组件后进入幻灯片原生界面，键盘放大从 78% 到 100% | 原生帧未稳定显示；鼠标缩放、文本选择及播放画面未通过端到端验收，须与普通侧栏在相同环境逐项对照 |
| Forge | 会话面板的「本地变更」打开所属区域的 Forge 页；切换到「未暂存」后列出夹具差异，并能在文件菜单点选具体文件 | 变更请求入口、定位后的渲染、与现有变更审查的资源和检出目录隔离 |
| 会话数据诊断 | 从官方组合包启用；原始日志、对话分组、节点详情，以及从工作台对话反查诊断行 | 诊断行到消息的高亮及同会话两个区域的端到端定位 |
| 实验终端组合 | 工作台对话提供显式 Agent 终端入口；仍使用 DSH 终端控制器和授权 | 实际 Agent 终端的显示、接管、关闭、多实例进程保留 |
| 社区网页预览 | 原样安装 `0.1.0` 后，可从无会话的工作台内页同步导航到本地网页，撤销及恢复工作台许可生效 | 安装、重装及跨模式并行的完整回归 |
| Bay → DSH | 普通右侧栏打开 Bay 功能指南和绑定对话的 Agent 轨迹 | 已保存实例在重启、禁用、重装以及访客模式下的完整回归 |

自动化覆盖生效注册与覆盖冲突、资源身份、命令迟到回执、发起位置路由、进度条导航重放和旧布局恢复等。R12 `pnpm verify` 通过（186 个文件，1,253 项测试）；严格离线漂移扫描通过（103 项固定完整性摘要，0 项发现）。离线扫描不验证远端新版本。

正式发布仍阻断。桌面矩阵还需覆盖同会话跨模式、两个工作台并行、同插件多实例、嵌套开页、过期异步结果、覆盖冲突、重启恢复、撤权、启停重装和访客拒绝。RC 发布后按新标签重新盘点，执行 `pnpm scan:dsh-drift`、`pnpm verify` 和隔离桌面矩阵；官方必测项未通过或发生串台均不发布。
