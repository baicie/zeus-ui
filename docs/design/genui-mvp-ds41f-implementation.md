# Zeus GenUI MVP 实施设计

**交付给 ds41-f · 2026-12-04 · 状态：设计完成，产品待实现。**

第一条用户旅程是打开 Terminal 的 **AI 结果区**、查看当前 SSH 主机的资源、点击刷新，再看到同一张卡片更新数值和采集时间。先在浏览器用一份 A2UI 消息跑通交互，再将数据源接到 Terminal 的只读 Inspector。浏览器示例可重复验证输入焦点，桌面场景验证真实会话、IPC、数据和销毁。首个场景由宿主根据工具结果生成结构，启动与刷新均无需模型账号。

## 1. 实现边界与调查基线

| 仓库           | 调查版本                                                 | 本期变更                                                                                       |
| -------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Zeus Core      | `main@99cfdd4f`                                          | 响应式同步和依赖审计修复已合入，沿用现有 Signal、DOM、Compiler、SSR 和 WC 公共 API             |
| zeus-ui        | `main@dd9d164`                                           | 实现 `@zeus-web/genui`、受支持的组件目录、独立 WC 和 ai-showcase 可运行页面                    |
| zeus-ecosystem | `main@740069b`                                           | 保留应用、Playground 和现有 main → Demo 通道。共享 Playground 接入 Studio 时再声明 UI 消费关系 |
| Terminal       | 远端 `main@f0bdfb04`；本地 `08b4c8e8` 工作树另有在途修改 | 在 React 的 AI 结果区增加一个 WC 和本地数据适配器，复用实际集成基线的 Inspector                |

表中 SHA 是调查快照。Terminal 首个集成以已提交的 `f0bdfb04` 为准，入口和取消语义见第 6 节。AI Ops、性能优化与 Studio 的启动条件见第 8 节。

**GenUI 与响应式内核可分别交付。** GenUI 的路径绑定只用 UI 兼容包公开的 Signal、effect、batch、root 和 cleanup。Zeus Core 已在 `main@99cfdd4f` 对齐 Vue 3.5.47 的三项内部 watch 行为，详细对照在 Core 仓库 `docs/adr/reactivity-upstream-sync-2026-12.md`。在 UI 当前锁定的 Core 上即可实现并验证本设计，无需引入 Vue watcher、调整 peer 或等待新版本发布。[响应式语义](https://github.com/baicie/zeus/blob/4645cd00/docs/adr/ADR-001-reactivity-engine.md)

## 2. 从哪些代码开始

| 需求              | 可直接复用                                                                                                                                                                                                                                                                                                                                                                                                                                    | GenUI 需要补的部分                                                                                                                                                                                                                                                               |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 响应式 Store      | Core `createSignal`、`batch`、`createRoot`、`onCleanup`。Signal 是浅层值，采用 `Object.is` 判等。UI 已通过 `@zeus-web/zeus-compat` 重导出这些公开 API。[Core 原语](https://github.com/baicie/zeus/blob/4645cd00/packages/core/signal/src/primitives.ts) · [UI 导入入口](../../packages/zeus-compat/src/index.ts)                                                                                                                              | 每个 Surface 的定义表、JSON Pointer 数据和绑定索引。`createAiStore` 持有 AI 事件及实体，`createViewStore` 提供 selector 和 dispose，作为消息源使用。[领域 Store](../../packages/ai-core/src/store/store.ts) · [视图 Store](../../packages/ai-core/src/controllers/view-store.ts) |
| 消息、Tool Result | `Message.parts` 支持 `{id, kind:'structured', schema, value}` 和 `artifact-ref`。`ToolInvocation.resultAssetId` 可交给宿主 `loadAsset`；旧 Agent Console 的 `AgentConsoleToolCall.output` 为 `unknown`。[领域类型](../../packages/ai-core/src/domain/types.ts) · [宿主接口](../../packages/ai-core/src/host/adapter.ts) · [Agent Console](../../packages/advanced/agent-console/src/types.ts)                                                 | 消费已识别 schema 的结构化 part，在边界验证 JSON。保留宿主对资产的权限和读取。Terminal 此次直接消费 `ProbeResult`                                                                                                                                                                |
| 挂载与身份        | `render` 返回 disposer；编译后的 `<For by={…}>` 可复用同键节点。WC Runtime 的 `createRendererHost` 已定义 `mount/update/dispose` 和中止信号，同 key、同容器保留 handle，更换容器会重挂。[DOM](https://github.com/baicie/zeus/blob/4645cd00/packages/core/runtime-dom/src/render.ts) · [Renderer Host](https://github.com/baicie/zeus/blob/4645cd00/packages/web-c/web-c-runtime/src/renderer.ts)                                              | 为每个挂载的 ID 保存节点记录。UI 的导入检查不允许直接消费 `@zeus-js/web-c-runtime`；首版 Row/Column 用稳定 DOM 容器与按 ID 的子序列，复用 `zeus-compat` 的 Signal 与 root。跨父容器视为重新挂载；同父重排保持身份                                                                |
| 组件注册          | `createRendererRegistry<TNode>` 为 AI part 选 renderer，注册返回撤销函数。静态 `@zeus-web/registry` 存储包元数据。浏览器 `customElements` 与各包 `/wc` loader 负责注册 DOM 标签。[消息注册](../../packages/ai-primitives/src/content.ts) · [静态目录](../../packages/registry/src/component-schema.ts)                                                                                                                                        | 本地只读表以 `(catalogId, component)` 选受信工厂，与协议 schema 共用键。网络输入只能选择编译好的组件                                                                                                                                                                             |
| 跨框架与清理      | `defineElement` 集成 WC 生命周期。UI 的 `defineAiElement` 处理注册、升级前 property、连接和退订；普通 property 换引用会 reconnect。React 已有 property/event wrapper。`@zeus-web/ai-adapters` 提供 SSE/WebSocket。[WC](../../packages/ai-wc/src/element.ts) · [React 桥接](https://github.com/baicie/zeus/blob/4645cd00/packages/web-c/output-react-wrapper/src/runtime/createComponent.ts) · [传输](../../packages/ai-adapters/src/index.ts) | Terminal 使用一个 WC、一个稳定 property 和一个 action 接收方。现有 IPC 承担 SSH 探测。React 卸载时退订和取消在途任务                                                                                                                                                             |
| 编译              | Rust `transform_module` 共用于 Native/WASM。JSX 降级、IR 分析及 DOM/SSR 发射已有实现。[Compiler pipeline](https://github.com/baicie/zeus/blob/4645cd00/crates/zeus_compiler/src/pipeline.rs)                                                                                                                                                                                                                                                  | 目录工厂随包预编译。WebView 只解释声明式消息                                                                                                                                                                                                                                     |

**Core 工单已关闭。** PR #430 已将三项 watch 修复、回归用例及 `cross-spawn@7.1.0` override 和锁文件合入 `99cfdd4f`。该提交的 main CI 与 Canary dry-run 均已通过。ds41-f 直接从 UI 的浏览器切片开工。[合并记录](https://github.com/baicie/zeus/pull/430) · [main CI](https://github.com/baicie/zeus/actions/runs/47283652404) · [Canary](https://github.com/baicie/zeus/actions/runs/47283652437)

## 3. A2UI 1.0 的首版支持范围

固定官方规范快照 `07cedd297cea06a0c0a6ce29469e222b893884c9`。使用其 JSON Schema 2020-12、Basic Catalog 和上游示例做实现依据。实现时固定 schema 输入和许可证，用现有构建工具生成或编译离线验证器。`catalogId` 只用于本地查表。验证分两步，先检查 envelope，再按每个组件实际的 `@catalogId` 或 Surface 默认目录验证组件；在本地绑定相对的 `common_types.json` 与所选 `catalog.json`。[协议](https://github.com/a2ui-project/a2ui/blob/07cedd297cea06a0c0a6ce29469e222b893884c9/specification/v1_0/docs/a2ui_protocol.md) · [输入 schema](https://github.com/a2ui-project/a2ui/blob/07cedd297cea06a0c0a6ce29469e222b893884c9/specification/v1_0/json/agent_to_renderer.json) · [输出 schema](https://github.com/a2ui-project/a2ui/blob/07cedd297cea06a0c0a6ce29469e222b893884c9/specification/v1_0/json/renderer_to_agent.json) · [Basic Catalog](https://github.com/a2ui-project/a2ui/blob/07cedd297cea06a0c0a6ce29469e222b893884c9/catalogs/basic/v1/catalog.json)

**实现状态（2026-12-05）。** UI 包已提交固定快照 `agent_to_renderer.json`、`common_types.json`、Basic `catalog.json` 与 Apache-2.0 许可证，并用 Ajv 2020 standalone 在构建期生成四个 envelope validator；浏览器运行时不编译 schema、不调用 `new Function`。未知组件在官方 Schema 校验前按同一数组下标替换为最小合法定义，通过 envelope 后由本地目录降级为只读占位；已知组件的字段仍由官方 Schema 与本地支持 profile 双重校验。规模上限集中在 `GENUI_LIMITS`，消息字节、JSON 节点/深度、组件数、图深度、children、options、表格行列、日志条数与图表点数均在协议或字段入口拒绝。

| 入站消息或功能     | 首版处理                                                                                                                                                                                                        |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createSurface`    | 读取 `version:"1.0"` 和唯一动作键。支持内联 `components`、`dataModel`。已存在的 ID 再创建返回 `INTEGRITY_ERROR`；宿主给每次新会话生成独立 surfaceId                                                             |
| `updateComponents` | 每条给出的 ID 用完整定义替换，未列出的定义继续存在；省略的旧属性、事件和订阅撤销。根节点固定 `root`。父节点可先于子节点到达                                                                                     |
| `updateDataModel`  | `path` 省略或 `/` 替换整份模型，否则替换该路径值。显式 `value:null` 删除目标。组件定义不随数据替换；若要保存空指标，可在替换的父对象中携带值为 null 的字段                                                      |
| `deleteSurface`    | 释放该 Surface 的所有挂载、索引和订阅，其余 Surface 继续运行。迟到的更新按未知 Surface 处理                                                                                                                     |
| 绑定与动作         | 支持字面值、绝对 `{"@path":"/…"}`、静态 children ID 列表与 `action.event`。双向绑定本地写入，点击时才解引用 action context。出站 `{version:"1.0", action:{name,surfaceId,sourceComponentId,timestamp,context}}` |
| 明示未支持的能力   | 本期不协商 RPC、`@call`、动态子模板、跨 Surface 寻址、`sendDataModel:true`、自定义函数和未实现的 Basic 控件/变体。收到时返回带路径的 unsupported 诊断，保留上一份可用视图。对外标明“Zeus 支持的 A2UI 1.0 子集”  |

**首个可复制的官方目录样例。** 将下面的数组按顺序逐条传给 `applyMessage`；数组是演示输入，流中每个对象都是独立 envelope。页面起初显示“未采集”，第二条到达后显示“64%”。点击“刷新”时按下面的出站消息形状发送，时间戳由 renderer 在点击时生成。两条入站消息和一条出站消息均已通过该快照的官方 JSON Schema 校验。扩展目录的组件由 ds41-f 在实现时另验。

```json
[
  {
    "version": "1.0",
    "createSurface": {
      "surfaceId": "resource-example",
      "catalogId": "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
      "components": [
        {
          "id": "root",
          "component": "Column",
          "children": ["reading", "note", "refresh"]
        },
        {
          "id": "reading",
          "component": "Text",
          "text": { "@path": "/display/memory" }
        },
        {
          "id": "note",
          "component": "TextField",
          "label": "本地备注",
          "value": { "@path": "/form/note" }
        },
        {
          "id": "refresh",
          "component": "Button",
          "child": "refresh-label",
          "action": { "event": { "name": "refresh_inspector", "context": {} } }
        },
        { "id": "refresh-label", "component": "Text", "text": "刷新" }
      ],
      "dataModel": { "display": { "memory": "未采集" }, "form": { "note": "" } }
    }
  },
  {
    "version": "1.0",
    "updateDataModel": {
      "surfaceId": "resource-example",
      "path": "/display/memory",
      "value": "64%"
    }
  }
]
```

```json
{
  "version": "1.0",
  "action": {
    "name": "refresh_inspector",
    "surfaceId": "resource-example",
    "sourceComponentId": "refresh",
    "timestamp": "2026-12-04T00:00:00Z",
    "context": {}
  }
}
```

## 4. Surface 状态、API 与更新算法

```text
宿主送入完整 JSON 消息 → A2UI 适配与校验 → 按 surfaceId 路由
    ├─ 组件定义表 (id → 定义) → 树形关系变化 → 挂载、移动或释放节点
    └─ Data Model → 路径绑定 → Zeus Signal → 已挂载 DOM 的文本或 property
用户点击 → 读取当前按钮定义与上下文 → 标准 action envelope → 宿主意图处理
```

以下是拟导出的契约。`AgentActionEnvelope` 使用第 3 节的官方出站形状。`Diagnostic` 包含 code、message 和已知的 surfaceId、componentId、JSON Pointer。`Result<T>` 是带 value 或诊断的判别联合。

```ts
type Result<T> = { ok: true; value: T } | { ok: false; error: Diagnostic }
interface GenUiController {
  createSurface(payload: CreateSurfacePayload): Result<SurfaceId>
  mount(
    surfaceId: SurfaceId,
    container: Element | DocumentFragment,
  ): Result<() => void>
  applyMessage(input: unknown): Result<void>
  updateData(
    surfaceId: SurfaceId,
    path: string | undefined,
    value: JsonValue,
  ): Result<void>
  dispatchAction(
    surfaceId: SurfaceId,
    componentId: string,
  ): Result<AgentActionEnvelope>
  dispose(): void
}
```

- `createGenUiController({onAction, onDiagnostic})` 初始为空。`createSurface` 和 wire `createSurface` 走同一个创建入口，控制器生命周期内每个 surfaceId 只创建一次。删除 Surface 时释放定义、数据、监听器和 DOM，只留下已用 ID 标记，直到控制器销毁，以隔离同 ID 的迟到消息。`mount` 可在 `root` 到达前调用。每个 Surface 同时有一个挂载位置，换位置先执行旧 disposer，过期 disposer 通过挂载代次识别，不能拆掉新挂载。
- `applyMessage` 依到达顺序处理，先校验版本、消息、属性及受影响树，再一次 `batch` 提交。`batch` 只合并通知，无法撤销写入，因此先用临时变更集检查循环、重复 ID、双 parent 和字段类型。错误消息不修改有效模型。合法前向引用暂以锚点等待；根到达后只显示可达树。
- `updateComponents` 后按 `(id, catalogId, component)` 复用记录。相同定义是空操作，属性变化撤销旧绑定再装新绑定。子列表重排仅移动节点；同 ID 类型改变只卸载对应实例。脱离可达树的实例立即清理，定义保留以接受后续重新挂入。每个 `createRoot` 保存自己的 disposer。
- `updateData` 与协议共用同一路径实现，按 RFC 6901 解码 `~0`、`~1`；对象使用自有键，数组按有效索引寻址。使用不可变路径替换，枚举与更新路径相同、祖先、后代的已订阅指针；比较解析后的值再写 Signal。父对象整体替换时，无关的相同叶值不会通知。逐条数据更新不遍历 DOM，也不调用整张 Surface 的 `render`。
- `TextField` 用户输入先同步写回本地数据，随后同路径标签更新。仅当 live value 有差异才写控件。输入法组合期间保留编辑，记录最新外部同路径值；组合结束同步提交本地输入，再按约定处理组合期间的直接冲突（本地本次编辑优先，后续外部消息正常生效）。跨字段 patch 保持光标、选择区和选择器展开状态。子节点移动使用保留状态的移动能力，回退路径在三种 WebView 验证焦点。
- `dispatchAction` 从存活且可交互的源组件读取被批准的事件定义；名字和参数不接受调用方任意覆盖。结果经唯一 `onAction` 回调交给宿主。`dispose` 幂等地停止全部 mount、绑定和订阅；已销毁控制器的其余操作返回 disposed 诊断。
- 未知组件首次出现时渲染该 ID 的本地诊断占位，兄弟节点可继续显示；未知工厂仅由本地占位处理，不加载外部资源。已挂载节点若收到无效替换则保留旧视图，报告错误。Envelope、图结构和协议版本错误整条拒绝。路径合法但数据尚未到达时等待，值类型错误时标明字段，禁止将未知类型传给组件。错误只含定位与原因。模型内容按数据处理，禁止 HTML 直插、字符串执行或动态导入。
- `zw-genui-surface` 的唯一对象 property 为 `binding = {controller, surfaceId}`。元素在 connect 时挂载，binding 替换或 disconnect 时丢弃该次 mount；数据更新不更换 binding。React effect 绑定稳定对象，清理时解除绑定。宿主负责销毁 controller；React StrictMode 再次 setup 应创建新 controller 或重用仍存活的 owner。Node/SSR 导入只注册类型与函数，浏览器显式调用 `defineGenUiElements()`。

### 4.1 代码草案 · 整条组件消息的提交点

一个容易漏掉的情况是子节点从 A 移到 B。消息可以先列 B、再列 A；若逐项修改已挂载的树，在处理第一项时就会误报双父，或者先拆掉仍在使用的输入框。这段内部函数先覆盖整条消息的定义，再查最终父子关系。它也检查尚未连接到 `root` 的定义，让迟到的子树在挂入前就能报告环。

事务边界的理由和复核条件见 [ADR-GENUI-002](./adr/genui-mvp-decisions.md#atomic-model-local-dom)。

**调用前提。** 协议入口校验版本、唯一操作键和目录。更新指向活跃 Surface；创建操作的内联 components 从空候选表开始，连同初始数据一起通过才登记新 Surface。已知组件按完整字段校验。在已协商目录中首次遇到未知类型时，只接纳通过公共字段校验的只读占位，归一为无子边、无动作；用未知类型替换有效定义则拒绝。复制输入得到只读定义。`children` 是归一化的子 ID 列表，包含 Basic 的 `child` 或 `children`。泛型 `T` 保有类型、属性、动作和目录；`sameDefinition` 对完整规范化值作结构相等比较，包括数组顺序。

```ts
interface Layout {
  readonly id: string
  readonly children: readonly string[]
}

type GraphResult<T> =
  | {
      ok: true
      definitions: ReadonlyMap<string, T>
      changed: ReadonlySet<string>
    }
  | {
      ok: false
      reason:
        | 'duplicate-id'
        | 'root-as-child'
        | 'duplicate-child'
        | 'two-parents'
        | 'cycle'
      id: string
      related?: string
      componentIndex?: number
    }

function stageDefinitions<T extends Layout>(
  current: ReadonlyMap<string, T>,
  incoming: readonly T[],
  sameDefinition: (a: T, b: T) => boolean,
): GraphResult<T> {
  const seen = new Set<string>()
  const changed = new Set<string>()
  const next = new Map(current)

  for (const [componentIndex, node] of incoming.entries()) {
    if (seen.has(node.id)) {
      return { ok: false, reason: 'duplicate-id', id: node.id, componentIndex }
    }
    seen.add(node.id)
    const previous = current.get(node.id)
    if (previous && sameDefinition(previous, node)) continue
    next.set(node.id, node)
    changed.add(node.id)
  }
  if (changed.size === 0) return { ok: true, definitions: current, changed }

  function hadEdge(parent: string, child: string): boolean {
    const old = current.get(parent)
    return old !== undefined && old.children.includes(child)
  }

  const parentOf = new Map<string, string>()
  for (const node of next.values()) {
    for (const child of node.children) {
      if (child === 'root')
        return {
          ok: false,
          reason: 'root-as-child',
          id: node.id,
          related: child,
        }
      const parent = parentOf.get(child)
      if (parent !== undefined) {
        const reason = parent === node.id ? 'duplicate-child' : 'two-parents'
        // 已提交图合法，双父中至少有一条边来自本次输入。
        const id =
          reason === 'two-parents' && hadEdge(node.id, child) ? parent : node.id
        return { ok: false, reason, id, related: child }
      }
      parentOf.set(child, node.id) // 未到达的 child 也只能被一个父级引用
    }
  }

  const checked = new Set<string>()
  for (const start of next.keys()) {
    if (checked.has(start)) continue
    const path = new Set<string>()
    let cursor: string | undefined = start
    while (cursor !== undefined && !checked.has(cursor)) {
      if (path.has(cursor)) {
        // cursor 位于环中，每个节点都有父级；旧图无环，环中必有新增边。
        let child: string = cursor
        let parent = parentOf.get(child)!
        while (hadEdge(parent, child)) {
          child = parent
          parent = parentOf.get(child)!
        }
        return { ok: false, reason: 'cycle', id: parent, related: child }
      }
      path.add(cursor)
      cursor = parentOf.get(cursor)
    }
    for (const id of path) checked.add(id)
  }
  return { ok: true, definitions: next, changed }
}
```

**定位诊断。** Adapter 保留本次输入的 ID → components 下标和引用字段位置。重复 ID 使用返回的 `componentIndex` 指向第二条定义的 `id`。边错误返回本次定义内的父 ID 和子 ID，按原始 `child` 或 `children[i]` 定位；同父重复引用指向第二次出现的位置。例如旧图 B 挂在 A 下，本次只写 `B.children = ["A"]`，则定位到本次 `/updateComponents/components/0/children/0`。

**提交与恢复。** 以同一个受理顺序执行校验和提交。拒绝时返回定位诊断，保留原 Map、监听器和 DOM。成功且 `changed` 非空时，在一次 `batch` 中发布新 Map 并通知受影响的挂载。协调器用旧、新父子关系计算从 `root` 可达的受影响子树；之前等待某子 ID 的槽也要检查。健康实例收到相同定义时保持原样。如果本批 ID 对应上次挂载失败的占位，即使 `changed` 为空，也只对该实例重试挂载。单个工厂抛错时，已提交的模型保持有效，将该实例替换为可恢复的错误占位，其余继续。纯数据更新走绑定索引，不调用这段图校验。该草案在结构更新时扫描定义和边，时间与空间均为 O(V + E)，另计输入值的比较成本。

| 从同一棵树开始的输入                                                  | 应能从调用处观测到                                                   |
| --------------------------------------------------------------------- | -------------------------------------------------------------------- |
| root 同时包含 A、B，A 包含 input；一条消息先令 B 包含 input，再清空 A | 接受，input 最终只有 B 一个父级；若只改 B 则拒绝，旧 input 仍在 A    |
| 同条先更新 Text，再令一对尚未挂上的定义互相引用                       | 整条拒绝，Text 保持原值，下一条有效更新可继续                        |
| 父先引用 late，再收到 late 的定义；随后重复一份内容相同的新 JSON 对象 | 前向引用可补齐；重放时返回原定义表和空 changed，动作监听器仍只有一份 |

协议提交、绑定、宿主是三个不同的故障位置。实现和验收时从这里进入各自的决策记录与代码草案。

- [GenUI 架构决策记录](./adr/genui-mvp-decisions.md)
- [路径绑定、输入控件与清理草案](./genui-binding-code-draft.md)
- [Terminal 动作与请求归属草案](./genui-terminal-code-draft.md)

## 5. 十二种组件的实现契约

首版采用官方 Basic 的七个组件名和 Zeus 自有目录的五个组件名。自有目录采用项目仓库下的 URI `https://github.com/baicie/zeus-ui/catalogs/genui/v1` 作为不透明标识；在包内提供 `protocolVersion:"1.0"`、`$id`、`catalogId` 和对应 schema。本地打包解析，无远程目录下载。混用时在扩展节点显式指定 `@catalogId`。声明可用的控件、属性及变体；其他变体返回带路径的诊断。

| 能力与 wire 名称        | 首版输入、组件和更新规则                                                                                                                                                                                                                                                                               |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Text → `Text`           | 文字或 `@path` 写入已有 text node。Basic 的简易格式化子集复用安全 Markdown 解析，过滤 HTML、链接、图片；需要完整安全子集时选下项                                                                                                                                                                       |
| Markdown → `Markdown`   | Zeus 扩展 `text`，字符串或绑定。`parseMarkdown → markdownView`，用现有 `patchChildren` 仅更新这个叶节点。链接沿用 URL 检查，远程图片默认关闭。[解析](../../packages/ai-primitives/src/markdown.ts) · [视图](../../packages/ai-primitives/src/views.ts) · [DOM 更新](../../packages/ai-wc/src/patch.ts) |
| Row → `Row`             | `children: string[]`，flex 行，按子 ID 移动稳定节点                                                                                                                                                                                                                                                    |
| Column → `Column`       | 同一子节点机制，纵向布局；空列表、迟到的子定义都可展示                                                                                                                                                                                                                                                 |
| Card → `Card`           | 官方 `child` 为一个 ID，传给 `zw-card` 默认插槽。多个子项通过 Column/Row 组合。[Card](../../packages/primitives/card/src/card.tsx)                                                                                                                                                                     |
| Button → `Button`       | 官方 `child` 引用标签，`action.event` 描述点击意图；监听一次 `zw-button` 的 `press`，点击读取最新定义。支持键盘触发一次。[Button](../../packages/primitives/button/src/button.tsx)                                                                                                                     |
| Input → `TextField`     | 首版 `shortText`，要求可访问 label。`zw-input` 的 `value-change.detail.value` 同步写回可写 `@path`；字面值输入只保留控件本地编辑状态。[Input](../../packages/primitives/input/src/input.tsx)                                                                                                           |
| Select → `ChoicePicker` | `options:[{label,value}]` 映射为稳定 option；MVP 实现 `mutuallyExclusive`。协议的 `value` 始终为字符串数组，`[]` 为未选、`[v]` 为单选。只在 WC 边界转换为标量 `.value`，再由 `value-change` 转回数组。[Select](../../packages/primitives/select/src/select.tsx)                                        |
| Table → `Table`         | Zeus 扩展 `columns:[{field,header}]`，`rows:{"@path":…}` 解析为带唯一 `id` 的记录。用 property 传给 `zw-data-grid`，拒绝缺失或重复行键；值取允许的普通字段。[Grid](../../packages/advanced/data-grid/src/components/data-grid.tsx) · [行模型](../../packages/advanced/data-grid/src/core/row-model.ts) |
| Metric → `Metric`       | Zeus 扩展 `label`、`value`、可选 `unit`。文本标签、数值输出与单位各用独立节点；未采集或不可用显示 `N/A`，保留真实零值                                                                                                                                                                                  |
| LineChart → `LineChart` | Zeus 扩展 `label`、`points:{"@path":…}`，输入按时间升序的单序列 `[{t:number,y:number\|null}]`。用浏览器 SVG polyline 更新 points，空值处分段；空、单点、恒值需可读。附起止时间、最新值的文本摘要。暂不实现坐标轴引擎和手势                                                                             |
| LogViewer → `LogViewer` | Zeus 扩展 `entries:{"@path":…}`，输入 `[{id,text,level?}]`。按 ID 追加、订正或移除文本行；用户原本贴底才跟随。由宿主提供有界窗口；出现实测规模问题时接入已有虚拟列表。[VirtualList](../../packages/advanced/virtual/src/components/virtual-list.tsx)                                                   |

**一个扩展节点的写法**如下。宿主只在 `/readings/memoryPercent` 写数据。普通刷新复用 `mem` 节点；内存总量未知时由 formatter 显示 `N/A`。

```json
{
  "id": "mem",
  "component": "Metric",
  "@catalogId": "https://github.com/baicie/zeus-ui/catalogs/genui/v1",
  "label": "内存占用",
  "unit": "%",
  "value": { "@path": "/readings/memoryPercent" }
}
```

包放在 `packages/genui`。推荐将 protocol 校验、surface store、catalog 工厂和 WC 入口分开；按组件复杂度组织文件。`src/index.ts` 给出第 4 节的类型和 API，`./wc` 提供显式注册。Signal、root 和 batch 从 `@zeus-web/zeus-compat` 导入，组件从各包公开入口按需加载，UI 同仓依赖使用 `workspace:*`，跨仓 Core 使用 UI 已锁定的 peer 版本。为 Node 导入、DOM 构建和声明文件各做一次 smoke。[UI 导入策略](../../scripts/checks/check-zeus-workspace.ts) · [公共 API 索引](../internal/packages.md)

`packages/*` 已在 workspace 中，现有共享构建及候选打包跳过 private 包。作为一个可打包的 base 库接入时，同一改动更新两份当前 workspace 计数、结构/导入检查和公共 API 索引（当前 46 个，其中 base 17；新增后 47/18）。已发布配对记录、旧版本清单和 tag 保留原值。Terminal 可直接消费此包的归档。[包计数](../../scripts/release/workspace.ts) · [构建发现](../../scripts/commands/build.ts) · [候选打包](../../scripts/commands/prepare-demo-candidates.ts)

## 6. Terminal 的真实首场景

**入口放在 AI Dock 的可滚动结果区。** 在 `ai-dock-view.tsx` 中，给现有 `AiDockResult` 同一内容区增加“查看服务器资源”。点击后在原处显示“本地工具结果”卡片，旁边保留原有模型文本、审批、复制和取消。它使用当前活跃 SSH 会话，可在没有选中文本或配置模型时使用；已获批模型回复内也可展示同一个有类型的工具结果。Inspector 标签页继续提供原有视图。AI 功能被宿主编译关闭时保留该版本既有行为。[结果区](https://github.com/baicie/terminal/blob/f0bdfb04/packages/frontend/src/layout/ai-dock-view.tsx) · [文本结果](https://github.com/baicie/terminal/blob/f0bdfb04/packages/frontend/src/layout/ai-dock-result.tsx)

**Terminal 实现基线固定为 `f0bdfb04`。** AI 卡片只调用宿主的 `refreshCurrentHost()`，并与 Inspector 面板共用一个探测所有者。所有者调用 `runInspectorProbe(exec,{hostId,sessionId})`，桥接主线现有的 `session_exec`、`session_exec_cancel` 和 `cancelLast`。每次转交前，先让旧请求失效并等它收尾，防止一次取消误伤新的会话。桌面上其他任务的未提交工作树已有另一种按 requestId 取消的 IPC；首个切片从上述已提交版本建立，验收记录注明实际 Terminal SHA。[主线探测](https://github.com/baicie/terminal/blob/f0bdfb04/packages/frontend/src/features/inspector/inspector-probe.ts) · [主线 IPC](https://github.com/baicie/terminal/blob/f0bdfb04/packages/frontend/src/features/inspector/tauri-inspector-exec.ts) · [主线现有生命周期](https://github.com/baicie/terminal/blob/f0bdfb04/packages/frontend/src/layout/server-inspector-view.tsx)

| 步骤       | 实施行为与可见结果                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 绑定目标   | `right-panel.tsx` 在 Inspector 打开时才订阅 `useInspectorSessionId`。扩展到 AI 资源卡的活动期，从 active tab 映射后端 session；选区保存的 session 继续只服务模型上下文审查。无活动 SSH 则按钮置灰并解释原因。[订阅](https://github.com/baicie/terminal/blob/f0bdfb04/packages/frontend/src/layout/use-inspector-session-id.ts) · [面板](https://github.com/baicie/terminal/blob/f0bdfb04/packages/frontend/src/layout/right-panel.tsx) |
| 首次打开   | 新增宿主适配文件 `features/genui/inspector-surface.ts` 和小型 React WC 挂载组件。一次用户点击触发已有只读 probe，同时显示采集中。绑定所有者保存在该次面板实例内，包含 host、后端 session、代次及唯一 surfaceId                                                                                                                                                                                                                         |
| 映射结果   | 现有 `ProbeResult.metrics` 提供 OS、load、uptime、CPU、内存和磁盘用量；`observedAt` 与 `ttlMs` 给出采集时间和过期判据。复用 `ratioPercent` 和现有格式化函数。卡片使用 Column/Card + Text + Metric + Button，只发送指标和必要状态。无来源字段显示 `N/A`，失败时保留上次采集时间并说明“刷新失败”                                                                                                                                         |
| 局部刷新   | 初始 `createSurface` 发送一次，成功后以 `updateDataModel` 替换 `/readings`，状态和时间写入 `/status`。不覆盖 `/form` 等其他路径。按钮使用第 3 节空 context 的 `refresh_inspector`；宿主在回调检查存活绑定、surfaceId、sourceComponentId、当前活动会话和 in-flight 状态，再调用已有探测。所有主机与会话参数均取自宿主                                                                                                                   |
| 断开和清理 | 关闭、重连、切换 tab/host 或结束工具结果时取消本次请求、退订、dispose。丢弃旧代次的成功与错误；迟到结果不能改写下一台机器。错误使用已有 timeout、denied、disconnected、unsupported 等状态。沿用 60 秒 TTL，只更新过期提示，用户点刷新才重新读取                                                                                                                                                                                        |
| 工具边界   | 此场景使用 Inspector 的固定只读集合、SSH 会话和 Tauri IPC，无需再经模型或 MCP 执行第二次。保留现有 Agent/工具模块对其他操作的权限、审批与执行；文本形式的“命令”仍只能显示。Docker 管理、进程/日志诊断等候独立的有类型宿主工具与真实需求                                                                                                                                                                                                |

**把新包交给另一个仓库。** 在已提交的 UI SHA 上执行 `pnpm build --exact @zeus-web/genui --force`，从 `packages/genui` 执行 `pnpm pack --pack-destination <绝对制品目录> --json`。首证可将该 tarball 放到 Terminal 的 `vendor/genui/<UI完整SHA>/`；在 frontend 清单用相对 `file:../../vendor/genui/…tgz` 并提交对应锁文件。检查打包清单已将 `workspace:*` 转为精确版本，归档含 `dist`、`./wc`、类型和必要样式；在干净的 Terminal checkout 用其自身 pnpm 冻结安装，并实测只载入一个 Signal runtime。同批改动的既有 UI 依赖也应打同源 tarball 并覆盖对应解析。三平台共用该输入；无需 npm publish、本机全局 link 或绝对路径依赖。

后续 Terminal 场景沿用同一入口。Docker 管理先选“列出容器”，表格按宿主返回的容器 ID 排列；写操作交回 Terminal 已有确认流程。进程与日志诊断按宿主的进程身份和日志游标读取一段有界结果，使用 Table 与 LogViewer，换会话即取消。两项均在确认实际工具接口、权限和错误契约后排期。

## 7. ds41-f 的实施顺序和签收条件

| 次序                   | 修改入口                                                                                | 何时可交付                                                                                                             |
| ---------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 1 · 最小垂直切片       | UI `packages/genui`、`examples/ai-showcase/src/main.tsx` 注册 `#/genui`，增加资源样例页 | 浏览器已能打开、输入备注、触发一次刷新。用第 3 节的 fixture 展示数据与 action，而非只提交协议类型                      |
| 2 · 完成目录与生命周期 | 绑定索引、12 个工厂、WC、针对性回归；页面补上目录样例                                   | 同一页面实际显示 12 种能力；逐项覆盖空数据、缺失绑定或前向引用和销毁。拒绝未知/错误输入后仍可继续处理合法消息          |
| 3 · Terminal 宿主      | frontend 消费候选包，接入第 6 节的 AI 结果区、会话和只读探测                            | 在 Tauri 连接受控测试 SSH 主机，读到真实指标与采集时间；一次刷新、切换会话和关面板均表现正确。模型自由文本不能触发探测 |
| 4 · 跨平台复验         | 沿用现有 `e2e/gui`、WDIO 和人工原生窗口                                                 | 分别记录三个桌面 OS 的实跑结果、Terminal/UI SHA、WebView、用到的 SSH fixture、可复查的截图或 run。阻断原因按平台记录   |

**开发与复验命令**（各仓在自己的根目录运行）。现有 UI 工具链使用 pnpm 10.33.4；新包和 `#/genui` 仅在 ds41-f 完成对应切片后可用。[UI 示例](../../examples/ai-showcase/src/main.tsx) · [Terminal 命令](https://github.com/baicie/terminal/blob/f0bdfb04/package.json)

```sh
# zeus-ui，新增包后
pnpm build --exact @zeus-web/genui
pnpm --filter @zeus-web/genui check
pnpm check:zeus-imports
pnpm check:zeus-workspace
pnpm --filter @zeus-web/example-ai-showcase build
pnpm --filter @zeus-web/example-ai-showcase dev
# 浏览器打开 http://127.0.0.1:5190/#/genui

# Terminal，接入依赖后
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build:frontend
pnpm dev
# 现有 GUI runner，下面是拟新增的定向 spec
node scripts/run-gui-e2e.mjs --spec specs/genui-inspector.e2e.mjs
```

**浏览器可观察断言。** 分两次操作：一次聚焦备注并记下节点引用与选区，另一次让选择器保持展开。每次通过测试驱动送入一个无关指标更新，分别核对节点、选区或展开状态，以及新的指标值。用双向输入更新第二处文本；测试重复补丁、根替换、乱序到达的父子定义、同 ID 换类型、同级排序、删除和两次 dispose。点刷新本身会把焦点交给按钮，因此焦点测试单独通过驱动送消息。Markdown、表格、趋势线与日志分别用真实样本验证可读内容。日志更新不移动已向上滚动的阅读位置。关闭后再送消息不得产生 DOM 改变或调用宿主。

**真实桌面矩阵。** 三行都在真实应用中打开 AI Dock，连同一受控 SSH 测试目标，核对结果归属与采集时间，刷新时保持卡片实例，故意断开后提示错误。另用两个会话复验 A 的延迟结果不能落到 B。桌面 OS 与远端被测服务器 OS 分别记录；不需要为此搭建三个新的服务器。GUI runner 当前的 dock 与 resource-curve 用例仅验证已有功能，须有针对新卡片的断言。亦可在真实桌面手验并留记录。Windows/Linux 现有工作流是信息性 job，须读取该场景的实际结果。[原生 GUI workflow](https://github.com/baicie/terminal/blob/f0bdfb04/.github/workflows/native-gui-e2e.yml)

| 桌面               | 可用路径                        | 本设计时状态 |
| ------------------ | ------------------------------- | ------------ |
| macOS / WKWebView  | 原生窗口或现有 macOS GUI runner | 待实现后实跑 |
| Windows / WebView2 | 原生窗口或 Windows GUI job      | 待实现后实跑 |
| Linux / WebKitGTK  | 桌面窗口或现有 Xvfb job         | 待实现后实跑 |

## 8. 后续批次的设计与启动条件

| 批次         | 输入、处理与输出                                                                                                                                                                                                                                                                                                               | 开工条件与首个验证                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AI Ops       | 东方巡检已定位至 Bonree `60f4a19f` 下的 `packages/skills/agents/dongfang3/skills/apm-inspection-ai/scripts/`。从 `reporting/view_model.py` 的 `ReportViewModel` 与允许展示的证据索引作纯投影，原有两份 Mustache HTML 继续归档。总纲所述 Jinja2 链路的生产者和样本另待确认。大序列由宿主按引用装入 Data Model。                 | Terminal 首片通过后，取一份脱敏的已封存报告对照问题、单位和来源。封存后只读；补证限于封存前调查，由已授权宿主调用 `inquiry.py` 的现有能力并校验目标、请求、revision 与预算。收到结果后只更新受影响数据。真实浏览器宿主、路由、身份与执行授权在接入时确认。                                                                                                                                                                                                      |
| Core 优化    | 取 Terminal 高频 patch、长日志、DOM 重排和反复挂载销毁的真实录制，在相同输入和机器记录更新耗时、主线程任务、变更节点数、活动订阅与释放后堆增长。先找出成本在宿主转换、UI 工厂还是 Core primitive                                                                                                                               | 出现可复现卡顿、身份丢失或资源增长才开优化。用同一录制做前后对比；现有虚拟列表能解决时先复用。仅在 Core 可定位时改 Core，保留语义和焦点回归                                                                                                                                                                                                                                                                                                                     |
| GenUI Studio | 在 ecosystem Playground 内复用预览与现有 sandbox。Protocol Editor 输入 envelope，Data Model Editor 产生同一 `updateDataModel`；Catalog 来自包内实际 schema，Live Preview 复用本 renderer。Patch Timeline 顺序记录脱敏输入，Action Inspector 展示已解析意图，Session Replay 从空 controller 重放快照/消息，回放时禁用外部副作用 | Terminal 或 AI Ops 出现需要重现的交互后先支持“导入一次会话 → 定位某个 patch → 看到同一 UI”。Playground 当前未被列入 UI 候选消费者，引入包时补充依赖识别与候选安装。动态 TSX 后续只走既有 sandbox。沿用 main → Demo，不另建部署治理。[候选构建](https://github.com/baicie/zeus-ecosystem/blob/740069b/scripts/release/demo-candidate-build.mjs) · [Playground](https://github.com/baicie/zeus-ecosystem/blob/740069b/apps/playground/src/playground/examples.ts) |

AI Ops 的第一份对接样本应追到同一条证据：指标或 Finding 引用 evidenceId，宿主用它读取 Collector 条目和时间窗口，用户点击后能看见来源；重复补证按 requestId 去重。调用链的 spanId 和 parentId 保持原关系，大段原始日志按游标读取。Studio 的最小回放样本则共用第 3 节消息：依次显示初始读数、指标变化和一次出站意图，回退到上一条时从最近快照重放到指定位置。

**本次交接的验收边界。** 文档中的源码入口、Core CI 修复与 A2UI 样例均可独立复核。下一轮签收需要可打开的浏览器界面、AI 结果区的真实探测和逐平台结果；UI 设计图、测试替身和协议样例只覆盖各自的验证范围。

实施时同时使用以下两个附录。组件目录附录定义每个 wire 字段、允许的绑定值、DOM 事件和十二类组件的完整样例。实施手册定义文件所有者、逐步数据更新算法、Terminal 状态机、失败判据和真实 GUI 复验顺序。

- [GenUI 组件目录与浏览器验收契约](./genui-catalog-contract.md)
- [GenUI 第一轮实施手册](./genui-implementation-handoff.md)
- [Terminal Inspector 合成回放](./genui-inspector-replay.json)
