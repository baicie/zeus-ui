# GenUI 第一轮实施手册

本手册配合[主设计](./genui-mvp-ds41f-implementation.md)使用。ds41-f 先交出一个可以输入、刷新的页面，再接上第二个宿主。以下文件名为建议的改动位置；字段、事件时序、DOM 身份和出错后的可见结果是验收契约。

实施前可按问题定位参考代码。整条消息的图校验见[主设计 §4.1](./genui-mvp-ds41f-implementation.md)，控件身份与释放见[绑定草案](./genui-binding-code-draft.md)，刷新、取消与旧会话回包见[宿主草案](./genui-terminal-code-draft.md)。跨模块取舍由[架构决策记录](./adr/genui-mvp-decisions.md)统一维护。

## 1. 第一个工作日应能打开什么

在现有 ai-showcase 中访问 `#/genui`，页面标题为“服务器资源”。有一个“本地备注”输入框、显示该备注的第二处文字、当前内存占用、采集时间和一个“刷新”按钮。数据来源标签明确写“示例数据”。第一次采集显示 50%，第二次显示 63%；CPU 未采集显示 `N/A`，负载的真实零值显示 `0`。另外放一个“发送下一条样例消息”控件，只属于示例宿主。它和 renderer 使用普通消息接口，不在公共包加入测试控制 API。

首个 Terminal 页面展示同一组指标，在 AI 面板的结果列表中显示“本地工具结果 · 服务器资源”。采集时间、单位和错误文案沿用 Terminal 语言环境。终端不需要展示示例的备注和演示控件。验收时对照本次已连接 SSH 会话返回的 ProbeResult，核对主机、实际数值和采集时间。50% 与 63% 只用于合成回放。前端仍由 React 驱动，卡片内部交给 `zw-genui-surface`。

## 2. 文件、所有者与第一条调用链

| 仓库及拟改位置                                                                                              | 实现职责                                                                                                   | 合入前能回答的问题                                                           |
| ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| UI `packages/genui/src/protocol.ts`                                                                         | 固定版本校验、本地 catalog 选择、将完整 envelope 规范化成四种命令。两个宿主使用同一解析器                  | 给一个带两个操作键的消息，是否在改动模型前返回定位到键的错误？               |
| UI `packages/genui/src/surface.ts`                                                                          | 每个 controller 持有 Surface 表。每个 Surface 持有定义、数据、活跃挂载与递增挂载代次。实现主设计的六个方法 | 同名组件出现在两张 Surface 中，一处更新是否只改变其中一张？                  |
| UI `packages/genui/src/bindings.ts`                                                                         | Pointer 解码、不可变路径写入、当前有订阅的路径与读取器。Signal/root 由 `@zeus-web/zeus-compat` 提供        | 修改 `/metrics/cpu` 会不会通知 `/metrics/cpuTemp`？                          |
| UI `packages/genui/src/catalog/` 和 `src/dom.ts`                                                            | 12 项本地 schema 与受信工厂；图结构只负责父子挂接，叶工厂只拥有它创建的节点和监听器                        | 在 input 后面插入一个 metric，原 input 节点、输入值和焦点是否一致？          |
| UI `packages/genui/src/wc.ts`、现有 `examples/ai-showcase/src/main.tsx`                                     | 导出 `./wc`，在浏览器按需注册；React 路由只创建 controller 并传 property                                   | Node 导入和浏览器 StrictMode 的两次 effect setup 均可工作？                  |
| Terminal `layout/right-panel.tsx`、`layout/ai-dock-view.tsx` 与拟新增 `features/genui/inspector-surface.ts` | 取得后台会话，驱动现有 Inspector，投影结果，将卡片放进 AI 结果区                                           | 没有模型配置和终端选区、但有 SSH 时，是否仍能读取？断开 SSH 后能否解释原因？ |

`createRoot` 在 Zeus 建立的是 detached scope。每个组件实例在回调内接收 disposer，并将其返回给 mount owner，由后者显式释放。现有 `createEffect` 返回 `void`，清理通过 root 和 `onCleanup` 完成。组件绑定仅使用公开重导出的原语。[实现](https://github.com/baicie/zeus/blob/4645cd00/packages/core/signal/src/primitives.ts) · [UI 入口](../../packages/zeus-compat/src/index.ts)

以已经挂载的 Text 实例为例，工厂在创建时绑定一次。下例的 `readText` 对应解析后的单个路径 Signal，节点记录持有 `stopText`。当绑定路径变更时，撤销旧路径订阅，释放绑定 root，再为同一文本节点建立新绑定。同父换序只移动现有节点，不能触发这个步骤。

```ts
import { createEffect, createRoot } from '@zeus-web/zeus-compat'

// text 是工厂创建的 Text 节点；readText 是字段绑定提供的 Accessor<string>。
const stopText = createRoot(dispose => {
  createEffect(() => {
    const next = readText()
    if (text.data !== next) text.data = next
  })
  return dispose
})
```

### 一条数据更新的算法

1. Adapter 拿到完整对象，解析 `version`、单个操作键、`surfaceId` 和 Pointer；先检查目标是否存活。所有输入从 JSON 值进入，调用方后续修改原数组或对象不能绕过通知（接收时复制可变输入）。结构化对象按自有属性读取、用安全字典存放和写入，`__proto__` 等字段不能变成 JS 原型赋值。
2. Store 在本地候选模型上替换目标。绝对路径按段比较，`~1` 与 `~0` 按 RFC 顺序解码。对本 profile，根为对象，整根删除回到空模型；合法对象路径缺少中间对象时构造对象。已有标量不能穿透。数组索引要求规范十进制整数；可替换现有项或在末尾增加一项，越界空洞与 `-` 拒绝。删除数组项用紧凑数组，后续索引读者按新位置刷新。删除对象键时先查整条路径，缺少中间对象或最终键就返回成功并维持旧引用。例如对 `{}` 在 `/a/b` 写 `null`，结果仍为 `{}`，通知次数为零。根路径特殊规则优先于普通 key 解析。
3. 初版用 `Map<规范指针, 活跃绑定集合>` 作为反向索引，按 token 前缀选出相同、祖先、后代的订阅。数组删除还要更新该数组下位于被删除位置之后的绑定。允许扫描已订阅的路径；只向值变化的订阅写 Signal。先写清楚这个简单实现，真实追踪显示路径查找有瓶颈时再优化索引。
4. 单个 envelope 在完成所有校验后，以一次 `batch` 替换已提交模型、写入受影响 Signal。树形更新同样先在候选定义集合上校验整条消息。`batch` 不提供回滚；格式或图结构不合法时，在进入 batch 前返回。缺数据的合法 pointer 保留订阅，数据显示等候态。收到错误类型时由字段工厂报告局部诊断，合法数据到达后自动恢复。
5. 卸载先让本次代次失效，撤掉事件和订阅，逐项调用 disposer，最后移除 owned DOM；其他 sibling 和同容器外的 DOM 继续由各自 owner 管理。即使一个工厂清理抛错，其余清理也要执行，记录首个异常。复用同一 controller 再 mount 时，从定义和数据重新建视图。

| 可重复的输入（依序）                                                                      | 必须观察到的结果                                                                       |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| 分别绑定 `/cpu`、`/cpuTemp`、`/metrics~1raw/p95`；更新 `/cpu`，再更新 `/metrics~1raw/p95` | 只改变第一个与第三个叶节点；第二个不写 DOM                                             |
| 中间值起初缺失，后到 `updateDataModel /stats {"used":0}`                                  | `/stats/used` 的等待态切换为 0                                                         |
| 根上已有 focus 中的备注和一个 Metric，以新对象整体替换数据，备注值相同                    | 展示新读数；同一 Input 的 DOM 对象、选区和输入法组合状态保留                           |
| `updateComponents` 同条将子节点从 Column A 移到 Column B                                  | 校验最终整图；只允许一个父级。跨父移动可重挂该子树。同父换序必须保留实例和本地编辑状态 |
| 更新前 `root → box → label`，同一条中合法修改 label 并令 box 指回 root                    | 整条拒绝，旧 label 和布局均可见；下一条合法更新正常执行                                |
| 对已挂载节点，先从 children 移除后再挂回；`mount(A) → mount(B) → dispose(A)`              | 移除时清理监听器；重新挂入读当前模型；旧 disposer 无权拆掉 B                           |
| 两次相同的 `updateComponents` 与相同标量 patch；然后单击按钮                              | 同一节点、同一监听器，宿主只收到一次 action                                            |

JSON Pointer 细节属于本地支持 profile。文档例子固定于官方 1.0 快照；额外的 profile 拒绝应向宿主报告，便于区分“语法错误”和“此实现尚不支持”。[A2UI 数据模型](https://github.com/a2ui-project/a2ui/blob/07cedd297cea06a0c0a6ce29469e222b893884c9/specification/v1_0/docs/a2ui_protocol.md)

### 接受、拒绝与降级

协议层 `Result` 只有两类结果：整条成功或整条拒绝。成功可以同时发出局部显示诊断。格式错误、未知 Surface、同一列表内重复 ID、双 parent、环、已知控件定义非法，以及把现有有效节点换成不受支持的定义，均在提交前拒绝整条消息。首次出现且 envelope 合法、仅类型未知的定义可以存为受控占位，保留其 ID 并报告诊断；已挂载的兄弟继续显示。占位不订阅 action。合法替换占位后恢复正常视图。数据绑定的未到达、错误类型、恢复分别属于等待、诊断、正常三种显示状态。

工厂首次挂载或更新抛错时，消息已通过验证且数据已提交，`applyMessage` 返回成功并通知局部诊断。只清理该实例的 root、监听器和半初始化节点，在原位置放置只读故障占位，兄弟节点继续工作。保留该 ID 的定义与依赖指针，收到涉及该实例的下一条有效定义或数据时重试挂载。验收时让工厂在注册监听器后失败一次，再送入有效更新；恢复后点一次按钮只能得到一次 action。

宿主监听 `onDiagnostic`，以 surfaceId、componentId 与字段路径定位问题；协议返回错误时按官方出站 error schema 编码。工厂内部使用的诊断不要直接扁平塞入 wire envelope。一个已确认的用户点击才触发一次 `onAction`；模型更新、mount、重新连接、Session Replay 都不应自行触发按钮。传入 JS 对象后不能动态解释字符串方法、CSS、URL 模块或模板代码。

## 3. Terminal 绑定和数据投影

在 `right-panel.tsx` 为 AI 与 Inspector 的资源工具分别提供当前活动 tab 对应的实际后台 session；AI 本身已有的“选区所属 session”参数原样服务选区功能。新卡片作为 AI 结果滚动区内独立工具结果，放在模型审批条件之外。给“本地工具读取”单独的文案，继续明确模型生成的命令需要用户操作。用现有 i18n 的 key 组织各语言显示。[主线面板](https://github.com/baicie/terminal/blob/f0bdfb04/packages/frontend/src/layout/right-panel.tsx) · [主线 AI 结果区](https://github.com/baicie/terminal/blob/f0bdfb04/packages/frontend/src/layout/ai-dock-view.tsx)

**宿主状态**由 `{hostId, backendSessionId, generation, request, lastSuccess, error}` 表达，`stale` 从最后成功时间派生。主线的 `cancelLast` 绑定的是最后发出的 exec。首个切片以主线 `f0bdfb04` 为基线，由一个探测会话独占这次调用，包装现有 `InspectorExec` 的两个阶段：每次转发 `exec` 前复查所属代次，取消后拒绝尚未开始的第二段；取消回调只可在仍拥有活动探测时调用。旧 owner 撤销后立即清除本地所有权，待旧取消/探测收尾才将共享桥交给下一次读取。`request` 是宿主本地的在途请求记录。在 `f0bdfb04` 的 IPC 调用中只传既有字段。listener、成功和失败返回均校验 host、后端 session 与代次；关闭右侧面板释放此次探测，交互 SSH 会话继续使用。[主线桥](https://github.com/baicie/terminal/blob/f0bdfb04/packages/frontend/src/features/inspector/tauri-inspector-exec.ts) · [探测的两个阶段](https://github.com/baicie/terminal/blob/f0bdfb04/packages/frontend/src/features/inspector/inspector-probe.ts)

| 用户可见状态             | 输入与实际动作                                                                   | UI、数据与身份                                                                     |
| ------------------------ | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| 无活动 SSH / idle        | 显示入口；打开本地终端或未连通时不能探测                                         | 提示“连接 SSH 主机后可查看资源”。不发 IPC                                          |
| 第一次打开 / loading     | 新建唯一 surfaceId，把 controller + surfaceId 设为 WC property，再启动一次 probe | 有真实主机名、采集中提示，未采集指标以 `N/A` 或等待态显示                          |
| 成功 / ready             | 校验归属，把 `ProbeResult` 映射为 `/readings`；`/status` 写采集时间/状态         | 只读卡片展示当前结果。用 `observedAt` 的实际时间；两次相同数值也要更新时间         |
| 再刷新 / refreshing      | 按一次启动一次，点第二次复用进行中的读取；Surface 的 `refresh` ID 保持稳定       | 保留上次读数、时间和按钮位置，提示“刷新中”。通过宿主的 in-flight 检查防重入        |
| 拒绝、超时或断开 / error | 保留该目标最后成功值，保存可展示的失败原因                                       | 让用户同时看到“刷新失败”及上次采集时间。首次即失败，显示原因和重试入口，不生成读数 |
| TTL 到期                 | 根据 `now - observedAt >= ttlMs` 更新显示                                        | 显示“已过期”，不会自动探测；关闭时释放定时器                                       |
| 换目标、关闭             | 先作废代次，再取消、解除 WC binding、清理 controller                             | 清除 A 的读数；在 B 上显示新入口等待主动读取，迟到的 A 读数和异常均丢弃            |

| 原始 `ProbeResult` 数据                                            | Terminal → GenUI `/readings` 映射                                                                                                 |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `metrics.os`、`metrics.load1`、`metrics.cpuPercent`                | 对应 `os`、`load1`、`cpuPercent`。保留 null 与 0 的差别                                                                           |
| `memoryUsedBytes/memoryTotalBytes`、`diskUsedBytes/diskTotalBytes` | 分别用现有 `ratioPercent(used,total)` 取得 `memoryPercent`、`diskPercent`；分母无效则 null。原始字节可用现有 `formatBytes` 格式化 |
| `uptimeSeconds` 与 `observedAt / ttlMs`                            | uptime 使用现有 formatter，时间戳使用毫秒，保留宿主本地语言。TTL 取回包值                                                         |
| `hostId, sessionId, source, notes`                                 | 身份在宿主内做归属校验；结构化 action 的 context 为 `{}`。来源或备注只展示已有宿主允许显示的说明，避免传递原始 SSH 输出           |

点击路径固定为 `zw-button press → dispatchAction(surfaceId,"refresh") → onAction → refreshCurrentHost()`。宿主确认当前绑定、源组件、动作名和 in-flight 状态。一次可接受的点击使探测计数加一；后台为一次 probe 分为 OS 探测与指标读取，计数表示用户请求次数。见[合成回放文件](./genui-inspector-replay.json)及[Terminal 实际格式化函数](https://github.com/baicie/terminal/blob/f0bdfb04/packages/frontend/src/features/inspector/server-inspector.ts)。

## 4. 分片开发与失败判据

1. **浏览器先见到一张活卡片。** 用主设计的两条 Basic 消息跑通 `createSurface → mount → applyMessage`。在示例页录下新读数、同一输入节点和单次 action。若点击只是 React 重绘、鼠标移开输入就丢字，先修 renderer，再接目录。
2. **验证协议与目录。** 用[十二种组件契约](./genui-catalog-contract.md)的完整样例执行支持/拒绝矩阵。真实浏览器校验默认插槽、键盘按键、Option 属性与受控输入；JS DOM 的快照无法覆盖原生焦点与 IME。一个主机业务场景无须强行展示全部十二种。
3. **用固定输入验证跨仓消费。** 同一 UI commit 打包，Terminal 冻结安装；归档包含 `./wc` 入口和所有工厂，React 只持有一个 WC ref。用合成回放驱动组件测试，记录各步的请求次数、控件实例和 Surface 状态；它不证明 SSH 或原生 GUI 已通过。
4. **在真实 GUI 复验。** 三个平台分别执行主设计第 7 节的定向 spec 或手验。复用 GUI SSH 测试的 host 种子和临时 profile，按真实 host 卡片连接、等待后台 session 建立。现有 dock 测试只覆盖面板和无会话提示。若当前分支的 fixture 在 Windows 上只提供主线探针不支持的远端 OS，可用同一受控 Linux SSH 目标验证 Windows 的 WebView2；分别记桌面 OS 和远端 OS。若没有可用测试主机，记录该平台尚缺真实读数。[种子](https://github.com/baicie/terminal/blob/f0bdfb04/e2e/gui/fixtures/seed-sftp-host.mjs) · [真实连接流程](https://github.com/baicie/terminal/blob/f0bdfb04/e2e/gui/specs/e2e-03-sftp-dock.e2e.mjs)
5. **交接最少证据。** 每个平台记 UI 与 Terminal SHA、实际 GUI/远端 OS、初次读取与刷新后的采集时间、关闭/切换结果及运行链接或截图。真实目标的数值可能不变，依据一次真实 probe 和更新时间判断刷新。域外的新协议、部署改造、商用网关和 Core 性能重写留给有实测需求的后续任务。
