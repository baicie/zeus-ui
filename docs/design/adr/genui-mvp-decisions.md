# GenUI MVP 架构决策记录

四项决策均待实现验证。所有者按维护职责列出，验收示例沿用[实施设计](../genui-mvp-ds41f-implementation.md)和[实施手册](../genui-implementation-handoff.md)。

<a id="ui-core-offline-profile"></a>

## ADR-GENUI-001 · UI 包负责 A2UI 离线子集

**状态** 拟议　**日期** 2026-12-04　**所有者** zeus-ui 的 GenUI 包维护者

**背景与选项**　协议版本和组件目录会随宿主需求演进。把适配器放进 Core 会把目录变更带入框架发布周期；按 URL 动态发现目录可以扩大覆盖范围，但同一份回放的校验和渲染也会依赖网络内容。

**选择与取舍**　将协议适配、路径模型、组件工厂和 WC 入口放在 `@zeus-web/genui`，经 `@zeus-web/zeus-compat` 消费已锁定的 Core 公共原语。固定 A2UI 1.0 快照 `07cedd297cea06a0c0a6ce29469e222b893884c9`，先离线校验 envelope，再以节点的 `@catalogId` 或 Surface 默认目录选择包内 schema 与受信工厂。四种入站操作和七个 Basic、五个 Zeus 控件构成首版范围。新控件需要随 UI 包交付。[组件目录契约](../genui-catalog-contract.md)

**验收与复核**　断网回放主设计的两条 Basic 样例，文字从“未采集”变为“64%”。已知控件定义含不支持的 `@call` 时，整条拒绝并报告字段位置，旧视图仍可交互。真实宿主需要新增协议能力时复核子集；只有公共原语存在可复现缺口时才复核 Core 边界。

<a id="atomic-model-local-dom"></a>

## ADR-GENUI-002 · 每条消息原子提交，按绑定更新 DOM

**状态** 拟议　**日期** 2026-12-04　**所有者** zeus-ui 的 Surface 与组件工厂维护者

**背景与选项**　模型和组件定义可先后到达。边校验边写会在环或非法字段出现时留下半次更新；整树重建虽然容易实现，却会丢失备注框的光标、选区和输入法组合状态。

**选择与取舍**　在候选模型或定义图上校验整条消息，通过后才用一次 `batch` 提交。按解码后的 JSON Pointer 段匹配受影响订阅，只写入值变化的 Signal。实例按 `(id, catalogId, component)` 复用，同父换序移动原节点；离开可达树就释放该实例的绑定、监听器和 root。前向引用保留锚点。提交后工厂抛错时，局部清理并显示只读占位，后续相关有效更新重试。首版允许扫描活跃订阅，以保持路径算法可核对。

**验收与复核**　在同一条定义更新中修改标签并引入环，整条拒绝，旧标签仍在；随后送入合法更新能成功。让备注框保持焦点与选区，单独送入指标更新，读数变化且备注仍是同一个 DOM 节点。重复卸载不残留监听器。真实宿主追踪显示路径查找成为瓶颈时复核索引。[更新与故障用例](../genui-implementation-handoff.md)

<a id="wc-host-actions"></a>

## ADR-GENUI-003 · WC 管理挂载，宿主处理动作

**状态** 拟议　**日期** 2026-12-04　**所有者** zeus-ui 的 WC 维护者与消费宿主维护者

**背景与选项**　React 面板会重接同一个元素。以属性字符串传控制器会丢失对象身份；让组件直接调用业务工具会将业务权限和监听器生命周期绑在一起。

**选择与取舍**　宿主显式注册 `zw-genui-surface`，通过唯一对象 property `binding = {controller, surfaceId}` 绑定。连接时挂载，替换 binding 或断开时释放当次挂载；宿主持有并最终销毁 controller。挂载代次隔离过期 disposer。用户操作由 `dispatchAction(surfaceId, componentId)` 读取当前可交互组件的事件定义，点击时解析 context，经单一 `onAction` 回调送出标准 envelope。宿主据此选择其获准的业务处理函数。

**验收与复核**　依次挂到 A、改挂到 B、执行 A 的旧 disposer，B 仍可用。重复相同补丁后点击一次仅收到一次 action，重连和消息回放均不触发业务调用。后续宿主需要不同的动作响应或生命周期时，先用实际交互复核本契约。[WC 与动作接口](../genui-mvp-ds41f-implementation.md)

<a id="terminal-and-sealed-reports"></a>

## ADR-GENUI-004 · Terminal 只读探测与 AI Ops 报告封存

**状态** 拟议　**日期** 2026-12-04　**所有者** Terminal Inspector 维护者、AI Ops 报告宿主维护者各自负责其调用与数据

**背景与选项**　Terminal 展示活跃 SSH 会话的当前读数，AI Ops 的封存报告则要求问题、单位和来源可追溯。两者都可使用同一展示目录。让 renderer 统一执行刷新或补证，会让消息里的参数影响目标选择与归档内容。

**选择与取舍**　Terminal 在 AI 结果区将 `refresh_inspector`（源按钮 `refresh`、空 context）映射到当前会话的只读 Inspector。宿主校验绑定、主机、后端会话和代次，合并在途刷新；切换时先作废旧代次，在旧探测收尾后交接桥。AI Ops 后续以 `ReportViewModel` 和获准的证据索引作纯投影，保留原 Mustache 归档。封存后只读；封存前由获授权调查宿主校验目标、请求、revision 与预算后补证，按 requestId 去重。两种宿主各自承担数据归属与授权。

**验收与复核**　Terminal 回放中，连续两次点击只新增一次在途探测，切换到 B 后 A 的迟到结果不能写入 B；桌面验收另核对真实 SSH 目标与采集时间。AI Ops 在 Terminal 首片通过、取得脱敏封存样本后复核，按 evidenceId 能从 Finding 查到来源和时间窗，浏览封存报告不启动补证或改写归档。[Inspector 合成回放](../genui-inspector-replay.json) · [桌面验收与后续批次](../genui-mvp-ds41f-implementation.md)
