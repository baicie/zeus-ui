# Zeus 包公共 API

本文件是 Zeus 包公共 API 的唯一权威来源。当前覆盖 `@zeus-web/zeus-compat`、`@zeus-web/themes`、
`@zeus-web/chat`、`@zeus-web/agent-console`、`@zeus-web/data-grid`、`@zeus-web/ai` 与 AI Headless V2
（`@zeus-web/ai-*`，见文末）；尚未迁移到本文件的包继续保持现有发布出口，后续变更公共 API 时必须补充对应章节。

## `@zeus-web/ai`

状态：`0.1.0` 发布准备，MVP 阶段，不承诺向后兼容。

根入口导出 `aiMetadata`、`renderAiJson`、`renderAiMarkdown` 与
`validateAiMetadata`。`./metadata.json` 提供相同元数据的 JSON 产物。

公共类型：`ZeusWebAiComponent`、`ZeusWebAiComponentName`、`ZeusWebAiEvent`、
`ZeusWebAiExample`、`ZeusWebAiIcons`、`ZeusWebAiMetadata`、`ZeusWebAiProp`、
`ZeusWebAiSlot`、`ZeusWebAiThemeName`、`ZeusWebAiValidationResult`。

```ts
interface ZeusWebAiEvent {
  name: string
  reactName: string
  description: string
  detail: Record<string, string>
  detailOptional?: string[]
}

function renderAiJson(metadata: ZeusWebAiMetadata): string
function renderAiMarkdown(metadata: ZeusWebAiMetadata): string
function validateAiMetadata(
  metadata: ZeusWebAiMetadata,
): ZeusWebAiValidationResult
```

`detail` 保存 payload 字段的类型。字段默认必填，`detailOptional` 列出可以省略的字段名；
该列表不得重复或引用 `detail` 中不存在的字段。JSON 保留该列表，Markdown 和组件文档
以 `nativeEvent?: Event` 等形式展示。`string | undefined` 表示字段值的类型，不自动表示
字段可以省略。元数据的可选性必须与组件源码和已安装的 Zeus Analyzer 解析结果一致。

## `@zeus-web/zeus-compat`

状态：`0.1.0` 发布准备，MVP 阶段，不承诺向后兼容。

Zeus 兼容基线：`0.1.1-beta.20`。该包只依赖 `@zeus-js/zeus` 与 `@zeus-js/zeus/capabilities`
（peer），不依赖 `@zeus-js/runtime-dom` 等未列入 Zeus downstream contract 的入口，也不暴露 Zeus
内部实现。

入口：

- `@zeus-web/zeus-compat`
- `@zeus-web/zeus-compat/capabilities`

### 根入口 API

响应式值：`createSignal`、`createMemo`、`createEffect`、`createRoot`、`batch`、`onCleanup`。

响应式类型：`Accessor`、`Setter`。

组件与 DOM runtime 值：`For`、`Host`、`Show`、`Slot`、`defineElement`、`render`。

context 值：`createContext`、`inject`、`provide`、`useContext`。

DOM context 值：`provideDOMContext`、`resolveDOMContext`。

DOM context 类型：`DOMContext`、`DOMContextResolution`。

```ts
type DOMContext<T = unknown> = Context<T>

interface DOMContextResolution<T> {
  found: boolean
  value: T | undefined
}

function provideDOMContext<T>(
  target: EventTarget,
  context: DOMContext<T>,
  value: T,
): void
function resolveDOMContext<T>(
  host: HTMLElement,
  context: DOMContext<T>,
): DOMContextResolution<T>
```

这两个函数由本包实现，不再从 `@zeus-js/runtime-dom` 转发。它们使用 Zeus custom element
的 DOM context 协议：子元素派发冒泡、`composed` 的 `zeus:context-request` 事件，`detail`
带 `id`（context 的 `Symbol`）和 `resolve(value)`；最近的 provider 应答后停止传播。
`defineElement({ consumes })` 与 `Context.Bridge` 使用同一事件，所以三者的值可以互相读取。
`provideDOMContext` 必须在 owner scope（custom element setup 或 `createRoot`）内同步调用，
scope 销毁时移除监听。lazy entry 之间用 `Symbol.for('<package>/context')` 保持同一 context
身份。事件名和 `detail` 形状由 Zeus 仓库约定，见 PR-24 报告中给 Zeus 的契约建议。

capability 值：`ZEUS_CAPABILITIES`、`getMissingZeusCompatRequirements`、
`assertZeusCompatRequirements`。

公共类型：`Component`、`Context`、`ContextBridgeProps`、`ContextProviderProps`、
`DefineElementContext`、`DefineElementMeta`、`DefineElementOptions`、`DefineElementSetup`、
`ForProps`、`HostProps`、`JSXValue`、`ShowProps`、`SlotProps`、`DOMContext`、
`DOMContextResolution`、`ZeusCapabilities`、`ZeusCompatRequirement`。

```ts
function getMissingZeusCompatRequirements(): ZeusCompatRequirement[]
function assertZeusCompatRequirements(): void
```

### `./capabilities` API

值：`ZEUS_CAPABILITIES`、`getMissingZeusCompatRequirements`、
`assertZeusCompatRequirements`。

类型：`ZeusCapabilities`、`ZeusCompatRequirement`。

```ts
function getMissingZeusCompatRequirements(): ZeusCompatRequirement[]
function assertZeusCompatRequirements(): void
```

历史 alias `computed`、`effect`、`nextTick`、`scope`、`state`、`untrack`、`watch` 已删除，且不提供
兼容转发。

## `@zeus-web/themes`

状态：`0.1.0` 发布准备，MVP 阶段，不承诺向后兼容。

主题 token 与组件展示样式的单一来源。语义颜色 token 定义在 `src/palettes.ts`，
内置主题 CSS 由 `scripts/emit-theme-css.ts` 从该文件生成；手改 CSS 会被
`theme:check` 与 `themes.spec.ts` 的字节级断言拦下。

入口：

- `@zeus-web/themes`（JS API）
- `@zeus-web/themes/tokens.css`
- `@zeus-web/themes/{default,slate,zinc,neutral,stone}.css`
- `@zeus-web/themes/components.css`
- `@zeus-web/themes/components/*.css`（按需的单组件 CSS）

### CSS 契约

每个主题文件包含：

- 浅色块 `:root, [data-theme='<name>']`：`color-scheme: light`、19 个语义颜色
  token（`--background` … `--ring`）、9 个 `--zw-*` 原生别名、19 个 `--zeus-*`
  Registry 别名；
- 暗色块（内置文件用 `.dark` 策略）：同样的三组变量，`color-scheme: dark`。

`--zw-*` 与 `--zeus-*` 都指向同一批语义 token，分别供 WC 包与 Registry 源码使用。

### JS API

常量与类型：

- `themeNames`、`themeCssImports`、`themeCssExports`、`themePackageName`
- `semanticColorTokens`（19）、`nativeAliasTokens`（9）、`radiusTokens`、`motionTokens`
- `radiusPresetNames` / `radiusPresets`、`motionPresetNames` / `motionPresets`
- `darkModeStrategyNames = ['class', 'data', 'media']`、`themeModeNames = ['light', 'dark']`
- 类型：`ThemeName`、`ThemeModeName`、`SemanticColorToken`、`NativeAliasToken`、
  `RadiusToken`、`MotionToken`、`RadiusPresetName`、`MotionPresetName`、
  `DarkModeStrategyName`、`ThemeTokenSet`、`ThemeColorOverrides`、`MotionPreset`

调色板与注册表：

- `themePalettes`：`Record<ThemeName, { light, dark }>`，权威颜色数据
- `themeRegistry` / `darkThemeRegistry` / `themeModeRegistry`
- `getThemeColors(theme, mode)`、`getThemeCssImport(theme)`、`getThemeTokens(theme)`、
  `getThemeTokensJson()`

生成：

- `createThemeCss(name, baseTheme?, overrides?, options?)`：返回完整 CSS 文本，
  `options.darkMode` 选 `class` / `data` / `media` 策略
- `createThemeBlockCss(params)`、`createBuiltinThemeFileCss(name, palettes)`、
  `generatedThemeCssMarker`
- 守卫：`isThemeName`、`isRadiusPresetName`、`isMotionPresetName`、
  `isDarkModeStrategyName`

```ts
import { createThemeCss } from '@zeus-web/themes'

const css = createThemeCss(
  'brand',
  'slate',
  { light: { primary: '12 80% 45%' }, dark: { primary: '12 70% 65%' } },
  { darkMode: 'data' },
)
// 选择器: :root, [data-theme='brand'] 与 [data-mode='dark']
```

样式分发模式、暗色策略、RTL、CSP 与样式隔离的完整说明见
[theming-and-distribution.md](./theming-and-distribution.md)。

## 所有组件包共享契约

状态：`0.1.0` 发布准备，MVP 阶段，不承诺向后兼容。

本节适用于 `packages/primitives/*` 和 `packages/advanced/*` 的 29 个公开组件包。
每个组件包都必须提供以下入口：

- 包根入口
- `./wc`
- `./wc/auto`
- `./react`
- `./vue`
- `./vue/global`
- `./custom-elements.json`
- `./zeus.components.json`

React 和 Vue 生成入口会分别直接导入
`@zeus-js/output-react-wrapper/runtime` 与
`@zeus-js/output-vue-wrapper/runtime`。因此组件包必须把两个 wrapper 包声明为普通
`dependencies`；消费者只需安装目标 `@zeus-web/*` 组件包和实际使用的框架，不得被要求
手工安装 `@zeus-js/output-*` 实现包。

`react >=18 || >=19` 与 `vue >=3` 是 optional peer dependencies。只使用 Web Component
入口的消费者不需要安装 React 或 Vue。

具名 slot 会映射为 React wrapper prop。组件 prop 与非默认 slot 不得同名，否则生成的
React 类型会产生重复属性，wrapper runtime 也会截获本应传给自定义元素的数据 prop。
存在语义冲突时保留数据 prop，并为 slot 使用独立的 `*Content` 名称。

## `@zeus-web/chat`

状态：`0.1.0` 发布准备，MVP 阶段，不承诺向后兼容。

入口：

- `@zeus-web/chat`
- `@zeus-web/chat/wc`
- `@zeus-web/chat/wc/auto`
- `@zeus-web/chat/react`
- `@zeus-web/chat/vue`
- `@zeus-web/chat/vue/global`
- `@zeus-web/chat/custom-elements.json`
- `@zeus-web/chat/zeus.components.json`

### 根入口 API

组件值：`Chat`、`ChatArtifact`、`ChatCodeBlock`、`ChatComposer`、`ChatMessage`、
`ChatThread`、`ChatToolCall`、`ChatTyping`。

组件类型：`ChatProps`、`ChatElement`、`ChatArtifactProps`、`ChatArtifactElement`、
`ChatCodeBlockProps`、`ChatCodeBlockElement`、`ChatComposerProps`、
`ChatComposerElement`、`ChatMessageProps`、`ChatMessageElement`、`ChatThreadProps`、
`ChatThreadElement`、`ChatToolCallProps`、`ChatToolCallElement`、`ChatTypingProps`、
`ChatTypingElement`。

聊天数据类型：`ChatRole`、`ChatMessageStatus`、`ChatToolCallStatus`、
`ChatArtifactKind`、`ChatMessagePartText`、`ChatMessagePartCode`、
`ChatMessagePartToolCall`、`ChatMessagePartArtifact`、`ChatMessagePart`、
`ChatMessageData`、`NormalizedChatMessageData`、`ChatAttachmentData`、
`ChatSendDetail`、`ChatAbortDetail`、`ChatRegenerateDetail`、`ChatMessageAction`、
`ChatMessageActionDetail`、`ChatArtifactOpenDetail`、`ChatValueChangeDetail`、
`ChatAttachmentChangeDetail`、`ChatCodeBlockAction`、`ChatCodeBlockActionDetail`。

虚拟列表类型：`ChatThreadScrollAlign`、`ChatThreadVirtualRange`、
`ChatThreadVirtualItem`、`ChatThreadVirtualSnapshot`、
`ChatThreadRangeChangeDetail`、`ChatThreadScrollOffsetChangeDetail`、
`ChatThreadVirtualizerOptions`、`ChatThreadVirtualizer`。

状态与流式 API：`ChatStore`、`ChatStoreSnapshot`、`ComposerState`、
`ComposerStateSnapshot`、`StreamBuffer`、`StreamBufferOptions`、`createChatStore`、
`createComposerState`、`createStreamBuffer`、`createChatThreadVirtualizer`、
`normalizeChatMessage`、`normalizeChatMessages`、`patchMessage`、
`appendMessagePart`、`getMessageText`、`hasMessageId`、
`areChatThreadVirtualItemsEqual`、`shouldSubmitFromKeyboardEvent`、
`shouldUpdateChatThreadVirtualSnapshot`。

#### 状态接口

```ts
interface ChatStoreSnapshot {
  messages: NormalizedChatMessageData[]
}
interface ChatStore {
  getSnapshot: () => ChatStoreSnapshot
  getMessages: () => NormalizedChatMessageData[]
  setMessages: (messages: ChatMessageData[]) => NormalizedChatMessageData[]
  appendMessage: (message: ChatMessageData) => NormalizedChatMessageData[]
  updateMessage: (
    id: string,
    patch: Partial<ChatMessageData>,
  ) => NormalizedChatMessageData[]
  appendMessagePart: (
    id: string,
    part: ChatMessagePart,
  ) => NormalizedChatMessageData[]
  clear: () => void
}
interface ComposerStateSnapshot {
  value: string
  attachments: ChatAttachmentData[]
}
interface ComposerState {
  getValue: () => string
  setValue: (value: string) => string
  clearValue: () => void
  getAttachments: () => ChatAttachmentData[]
  setAttachments: (attachments: ChatAttachmentData[]) => ChatAttachmentData[]
  addAttachment: (attachment: ChatAttachmentData) => ChatAttachmentData[]
  removeAttachment: (id: string) => ChatAttachmentData[]
  clearAttachments: () => void
  getSnapshot: () => ComposerStateSnapshot
}
interface StreamBufferOptions {
  onFlush: (value: string) => void
  requestFrame?: ((callback: FrameRequestCallback) => number) | undefined
  cancelFrame?: ((handle: number) => void) | undefined
}
interface StreamBuffer {
  push: (chunk: string) => void
  flush: () => void
  cancel: () => void
  getPendingValue: () => string
  isScheduled: () => boolean
}
```

#### 函数签名

```ts
function createChatStore(initialMessages?: ChatMessageData[]): ChatStore
function createComposerState(
  initialValue?: string,
  initialAttachments?: ChatAttachmentData[],
): ComposerState
function shouldSubmitFromKeyboardEvent(
  event: KeyboardEvent,
  submitOnEnter: boolean,
): boolean
function normalizeChatMessage(
  message: ChatMessageData,
): NormalizedChatMessageData
function normalizeChatMessages(
  messages: ChatMessageData[] | undefined,
): NormalizedChatMessageData[]
function getMessageText(message: NormalizedChatMessageData): string
function appendMessagePart(
  message: NormalizedChatMessageData,
  part: ChatMessagePart,
): NormalizedChatMessageData
function patchMessage(
  message: NormalizedChatMessageData,
  patch: Partial<ChatMessageData>,
): NormalizedChatMessageData
function hasMessageId(
  messages: NormalizedChatMessageData[],
  id: string,
): boolean
function createStreamBuffer(options: StreamBufferOptions): StreamBuffer
function areChatThreadVirtualItemsEqual(
  left: ChatThreadVirtualItem[],
  right: ChatThreadVirtualItem[],
): boolean
function shouldUpdateChatThreadVirtualSnapshot(
  current: ChatThreadVirtualSnapshot,
  next: ChatThreadVirtualSnapshot,
): boolean
function createChatThreadVirtualizer(
  options: ChatThreadVirtualizerOptions,
): ChatThreadVirtualizer
```

下表使用 JavaScript prop 名、DOM event 名和具名 slot 名；`-` 表示该组件没有对应的
公开能力。

### 组件契约

| Web Component        | props                                                                                                            | slots                                                                            | events                                                           | methods                                                                                                                                                                                            |
| -------------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `zw-chat`            | `autoScroll`, `disabled`, `emptyText`, `loading`, `messages`, `virtual`                                          | `artifact`, `composer`, `empty`, `header`, `loadingContent`, `sidebar`, `thread` | `abort`, `artifact-open`, `message-action`, `regenerate`, `send` | `appendMessage`, `appendMessagePart`, `clear`, `emitAbort`, `emitArtifactOpen`, `emitMessageAction`, `emitRegenerate`, `emitSend`, `getMessages`, `scrollToBottom`, `setMessages`, `updateMessage` |
| `zw-chat-thread`     | `ariaLabel`, `count`, `empty`, `estimateSize`, `loading`, `overscan`, `virtual`                                  | `default`                                                                        | `range-change`, `scroll-offset-change`                           | `getItems`, `getRange`, `getTotalSize`, `measure`, `resetMeasurements`, `scrollToBottom`, `scrollToIndex`, `scrollToOffset`                                                                        |
| `zw-chat-message`    | `interactive`, `messageId`, `role`, `selected`, `status`                                                         | `actions`, `avatar`, `default`, `footer`, `header`                               | `message-action`                                                 | `emitAction`                                                                                                                                                                                       |
| `zw-chat-composer`   | `ariaLabel`, `defaultValue`, `disabled`, `loading`, `maxLength`, `placeholder`, `rows`, `submitOnEnter`, `value` | `attachments`, `prefix`, `submit`, `suffix`                                      | `attachment-change`, `send`, `value-change`                      | `clear`, `focus`, `submit`                                                                                                                                                                         |
| `zw-chat-code-block` | `copied`, `filename`, `language`                                                                                 | `actions`, `default`, `filenameContent`, `languageContent`                       | `code-action`                                                    | `emitAction`                                                                                                                                                                                       |
| `zw-chat-tool-call`  | `name`, `open`, `status`, `toolId`                                                                               | `actions`, `error`, `input`, `output`, `summary`                                 | -                                                                | -                                                                                                                                                                                                  |
| `zw-chat-artifact`   | `artifactId`, `kind`, `open`, `title`                                                                            | `actions`, `default`, `footer`, `header`                                         | `artifact-open`                                                  | `openArtifact`                                                                                                                                                                                     |
| `zw-chat-typing`     | `active`, `text`                                                                                                 | `default`                                                                        | -                                                                | -                                                                                                                                                                                                  |

## `@zeus-web/agent-console`

状态：`0.1.0` 发布准备，MVP 阶段，不承诺向后兼容。

入口：

- `@zeus-web/agent-console`
- `@zeus-web/agent-console/wc`
- `@zeus-web/agent-console/wc/auto`
- `@zeus-web/agent-console/react`
- `@zeus-web/agent-console/vue`
- `@zeus-web/agent-console/vue/global`
- `@zeus-web/agent-console/custom-elements.json`
- `@zeus-web/agent-console/zeus.components.json`

### 根入口 API

组件值和组件类型：`AgentConsole`、`AgentConsoleProps`、`AgentConsoleElement`。

控制台数据类型：`AgentConsoleRole`、`AgentConsoleStatus`、
`AgentConsoleMessageStatus`、`AgentConsoleToolCallStatus`、
`AgentConsoleArtifactKind`、`AgentConsoleDiagnosticLevel`、
`AgentConsoleEventType`、`AgentConsoleMetadata`、`AgentConsoleMessage`、
`AgentConsoleToolCall`、`AgentConsoleArtifact`、`AgentConsoleDiagnostic`、
`AgentConsoleEvent`、`AgentConsoleState`、`AgentConsoleAppendMessageInput`、
`AgentConsoleUpdateMessageInput`、`AgentConsoleStartToolCallInput`、
`AgentConsoleFinishToolCallInput`、`AgentConsoleAddArtifactInput`、
`AgentConsoleAddDiagnosticInput`、`AgentConsoleSnapshotOptions`、
`AgentConsoleEventDetail`、`AgentConsoleStatusChangeDetail`、
`AgentConsoleArtifactSelectDetail`、`AgentConsoleResetDetail`、
`CreateAgentConsoleEventInput`。

状态与模型 API：`createEmptyAgentConsoleState`、`cloneAgentConsoleState`、
`resetAgentConsoleState`、`setAgentConsoleStatus`、
`appendMessageToAgentConsoleState`、`updateMessageInAgentConsoleState`、
`startToolCallInAgentConsoleState`、`finishToolCallInAgentConsoleState`、
`addArtifactToAgentConsoleState`、`addDiagnosticToAgentConsoleState`、
`selectAgentConsoleArtifact`、`createAgentConsoleMessage`、
`appendAgentConsoleMessage`、`updateAgentConsoleMessage`、
`getAgentConsoleMessageById`、`createAgentConsoleToolCall`、
`startAgentConsoleToolCall`、`finishAgentConsoleToolCall`、
`getAgentConsoleToolCallById`、`createAgentConsoleArtifact`、
`addAgentConsoleArtifact`、`getAgentConsoleArtifactById`、
`removeAgentConsoleArtifactById`、`createAgentConsoleDiagnostic`、
`addAgentConsoleDiagnostic`、`getAgentConsoleDiagnosticById`、
`getAgentConsoleDiagnosticsByLevel`、`createAgentConsoleEvent`、
`appendAgentConsoleEvent`、`filterAgentConsoleEventsByType`、
`getLatestAgentConsoleEvent`、`getLatestAgentConsoleMessage`、
`getLatestAgentConsoleToolCall`、`getLatestAgentConsoleArtifact`、
`getLatestAgentConsoleDiagnostic`、`createAgentConsoleId`、
`normalizeAgentConsoleId`、`resetAgentConsoleIdCounter`。

Provider API：`AgentProviderEventType`、`AgentProviderEvent`、
`AgentProviderRequest`、`AgentProviderRun`、`AgentProviderAdapter`、
`CreateMockAgentProviderOptions`、`createMockAgentProvider`、
`createReplayAgentProvider`。

#### 状态与 Provider 接口

```ts
interface AgentConsoleState {
  status: AgentConsoleStatus
  messages: AgentConsoleMessage[]
  toolCalls: AgentConsoleToolCall[]
  artifacts: AgentConsoleArtifact[]
  diagnostics: AgentConsoleDiagnostic[]
  events: AgentConsoleEvent[]
  selectedArtifactId?: string | undefined
}
interface AgentProviderRequest {
  input: string
  messages?: AgentConsoleMessage[] | undefined
  metadata?: Record<string, unknown> | undefined
}
interface AgentProviderEvent {
  type: AgentProviderEventType
  message?: AgentConsoleMessage | undefined
  delta?: string | undefined
  toolCall?: AgentConsoleToolCall | undefined
  artifact?: AgentConsoleArtifact | undefined
  diagnostic?: AgentConsoleDiagnostic | undefined
  status?: 'idle' | 'running' | 'waiting' | 'complete' | 'error' | undefined
  error?: string | undefined
  metadata?: Record<string, unknown> | undefined
}
interface AgentProviderRun {
  events: AsyncIterable<AgentProviderEvent>
  cancel: () => void
}
interface AgentProviderAdapter {
  name: string
  run: (request: AgentProviderRequest) => AgentProviderRun
}
interface CreateMockAgentProviderOptions {
  name?: string | undefined
  events?: AgentProviderEvent[] | undefined
}
```

#### 函数签名

```ts
function createAgentConsoleArtifact(
  input: AgentConsoleAddArtifactInput,
): AgentConsoleArtifact
function addAgentConsoleArtifact(
  artifacts: AgentConsoleArtifact[],
  input: AgentConsoleAddArtifactInput,
): AgentConsoleArtifact[]
function getAgentConsoleArtifactById(
  artifacts: AgentConsoleArtifact[],
  id: string,
): AgentConsoleArtifact | undefined
function removeAgentConsoleArtifactById(
  artifacts: AgentConsoleArtifact[],
  id: string,
): AgentConsoleArtifact[]
function createEmptyAgentConsoleState(
  status?: AgentConsoleStatus,
): AgentConsoleState
function cloneAgentConsoleState(
  state: AgentConsoleState,
  options?: AgentConsoleSnapshotOptions,
): AgentConsoleState
function resetAgentConsoleState(
  status?: AgentConsoleStatus,
  maxEvents?: number,
): AgentConsoleState
function setAgentConsoleStatus(
  state: AgentConsoleState,
  status: AgentConsoleStatus,
  maxEvents?: number,
): AgentConsoleState
function appendMessageToAgentConsoleState(
  state: AgentConsoleState,
  input: AgentConsoleAppendMessageInput,
  maxEvents?: number,
): AgentConsoleState
function updateMessageInAgentConsoleState(
  state: AgentConsoleState,
  input: AgentConsoleUpdateMessageInput,
  maxEvents?: number,
): AgentConsoleState
function startToolCallInAgentConsoleState(
  state: AgentConsoleState,
  input: AgentConsoleStartToolCallInput,
  maxEvents?: number,
): AgentConsoleState
function finishToolCallInAgentConsoleState(
  state: AgentConsoleState,
  input: AgentConsoleFinishToolCallInput,
  maxEvents?: number,
): AgentConsoleState
function addArtifactToAgentConsoleState(
  state: AgentConsoleState,
  input: AgentConsoleAddArtifactInput,
  maxEvents?: number,
): AgentConsoleState
function selectAgentConsoleArtifact(
  state: AgentConsoleState,
  artifactId: string | undefined,
): AgentConsoleState
function addDiagnosticToAgentConsoleState(
  state: AgentConsoleState,
  input: AgentConsoleAddDiagnosticInput,
  maxEvents?: number,
): AgentConsoleState
function getLatestAgentConsoleMessage(
  state: AgentConsoleState,
): AgentConsoleMessage | undefined
function getLatestAgentConsoleToolCall(
  state: AgentConsoleState,
): AgentConsoleToolCall | undefined
function getLatestAgentConsoleArtifact(
  state: AgentConsoleState,
): AgentConsoleArtifact | undefined
function getLatestAgentConsoleDiagnostic(
  state: AgentConsoleState,
): AgentConsoleDiagnostic | undefined
function getLatestAgentConsoleEvent(
  state: AgentConsoleState,
): AgentConsoleEvent | undefined
function createAgentConsoleDiagnostic(
  input: AgentConsoleAddDiagnosticInput,
): AgentConsoleDiagnostic
function addAgentConsoleDiagnostic(
  diagnostics: AgentConsoleDiagnostic[],
  input: AgentConsoleAddDiagnosticInput,
): AgentConsoleDiagnostic[]
function getAgentConsoleDiagnosticById(
  diagnostics: AgentConsoleDiagnostic[],
  id: string,
): AgentConsoleDiagnostic | undefined
function getAgentConsoleDiagnosticsByLevel(
  diagnostics: AgentConsoleDiagnostic[],
  level: AgentConsoleDiagnostic['level'],
): AgentConsoleDiagnostic[]
function createAgentConsoleEvent(
  input: CreateAgentConsoleEventInput,
): AgentConsoleEvent
function appendAgentConsoleEvent(
  events: AgentConsoleEvent[],
  input: CreateAgentConsoleEventInput,
  maxEvents?: number,
): AgentConsoleEvent[]
function filterAgentConsoleEventsByType(
  events: AgentConsoleEvent[],
  type: AgentConsoleEventType,
): AgentConsoleEvent[]
function createAgentConsoleId(prefix?: string): string
function resetAgentConsoleIdCounter(): void
function normalizeAgentConsoleId(
  value: string | undefined,
  prefix?: string,
): string
function createAgentConsoleMessage(
  input: AgentConsoleAppendMessageInput,
): AgentConsoleMessage
function appendAgentConsoleMessage(
  messages: AgentConsoleMessage[],
  input: AgentConsoleAppendMessageInput,
): AgentConsoleMessage[]
function updateAgentConsoleMessage(
  messages: AgentConsoleMessage[],
  input: AgentConsoleUpdateMessageInput,
): AgentConsoleMessage[]
function getAgentConsoleMessageById(
  messages: AgentConsoleMessage[],
  id: string,
): AgentConsoleMessage | undefined
function createAgentConsoleToolCall(
  input: AgentConsoleStartToolCallInput,
): AgentConsoleToolCall
function startAgentConsoleToolCall(
  toolCalls: AgentConsoleToolCall[],
  input: AgentConsoleStartToolCallInput,
): AgentConsoleToolCall[]
function finishAgentConsoleToolCall(
  toolCalls: AgentConsoleToolCall[],
  input: AgentConsoleFinishToolCallInput,
): AgentConsoleToolCall[]
function getAgentConsoleToolCallById(
  toolCalls: AgentConsoleToolCall[],
  id: string,
): AgentConsoleToolCall | undefined
function createMockAgentProvider(
  options?: CreateMockAgentProviderOptions,
): AgentProviderAdapter
function createReplayAgentProvider(
  name: string,
  events: AgentProviderEvent[],
): AgentProviderAdapter
```

### 组件契约

| Web Component      | props                                                                                                         | slots                                                         | events                                                     | methods                                                                                                                                                              |
| ------------------ | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `zw-agent-console` | `ariaLabel`, `artifacts`, `diagnostics`, `maxEvents`, `messages`, `selectedArtifactId`, `status`, `toolCalls` | `artifactsContent`, `diagnosticsContent`, `timeline`, `tools` | `agent-event`, `artifact-select`, `reset`, `status-change` | `addArtifact`, `addDiagnostic`, `appendMessage`, `finishToolCall`, `getEvents`, `getState`, `reset`, `selectArtifact`, `setStatus`, `startToolCall`, `updateMessage` |

## `@zeus-web/data-grid`

状态：`0.1.0` 发布准备，MVP 阶段，不承诺向后兼容。

入口：

- `@zeus-web/data-grid`
- `@zeus-web/data-grid/wc`
- `@zeus-web/data-grid/wc/auto`
- `@zeus-web/data-grid/react`
- `@zeus-web/data-grid/vue`

Web Component 标签：`zw-data-grid`。

### 组件属性

| 属性                 | 类型                               | 默认值   | 说明                   |
| -------------------- | ---------------------------------- | -------- | ---------------------- |
| `rows`               | `DataGridRowData[]`                | `[]`     | 客户端行数据           |
| `columns`            | `DataGridColumn[]`                 | `[]`     | 列定义                 |
| `rowHeight`          | `number`                           | `40`     | 固定估算行高           |
| `overscan`           | `number`                           | `4`      | 行窗口前后额外渲染数量 |
| `overscanColumns`    | `number`                           | `2`      | 列窗口前后额外渲染数量 |
| `virtual`            | `boolean`                          | `false`  | 同时启用行、列虚拟化   |
| `selectionMode`      | `'none' \| 'single' \| 'multiple'` | `'none'` | 行选择模式             |
| `selectedKeys`       | `DataGridRowKey[]`                 | `[]`     | 受控选择键             |
| `sortColumn`         | `string`                           | -        | 受控排序列             |
| `sortDirection`      | `'asc' \| 'desc'`                  | -        | 受控排序方向           |
| `ariaLabel`          | `string`                           | -        | Grid 可访问名称        |
| `resizable`          | `boolean`                          | `false`  | 启用列宽调整           |
| `keyboardNavigation` | `boolean`                          | `true`   | 启用单元格键盘导航     |
| `activeRowKey`       | `DataGridRowKey`                   | -        | 受控活动行             |
| `activeColumnId`     | `string`                           | -        | 受控活动列             |
| `diagnostics`        | `DataGridDiagnostics`              | -        | 可选性能诊断回调       |

`rows`、`columns` 与 `selectedKeys` 使用 shallow reactivity。读取这些 property 会保留调用方传入数组的
referential identity，Zeus 不会为数组或其中的对象创建 deep proxy。替换顶层数组引用会触发更新；直接修改
`rows[index]`、row/column 字段，或对 `selectedKeys` 执行 `push` / `splice`，不会触发响应式刷新。调用方必须
采用 replace-on-write，或通过 `setRows(nextRows)`、`setColumns(nextColumns)` / `setSelection(keys)` 提交
新的状态。

`diagnostics` 仅作为 DOM property 使用，不映射 attribute。未配置回调时 Data Grid 不读取诊断时钟，也不创建
DOM mutation observer。配置后可按需接收两类只读样本：

```ts
interface DataGridDiagnostics {
  onModelBuild?(sample: Readonly<DataGridModelBuildTiming>): void
  onCommit?(sample: Readonly<DataGridCommitTiming>): void
  measureNodeChurn?: boolean
}
```

列可以声明框架中立的 `cellRenderer`：

```ts
interface DataGridCellRenderer<
  TRow,
  TValue,
  THandle,
  TContainer = HTMLElement,
> {
  mount(
    container: TContainer,
    input: {
      rowKey: string | number
      columnId: string
      row: TRow
      value: TValue
    },
  ): THandle
  update(
    handle: THandle,
    input: {
      rowKey: string | number
      columnId: string
      row: TRow
      value: TValue
    },
  ): void
  dispose(handle: THandle): void
}
```

`row` 是 row data，`value` 是当前列字段值；二者不包含 ReactNode、VNode 或
框架实例。React/Vue 消费者应通过
`@zeus-js/output-react-wrapper/renderer` / `@zeus-js/output-vue-wrapper/renderer`
提供的 adapter 在 grid-owned container 内创建框架 root。可见范围 reconcile
对稳定 `(rowKey, columnId)` 调用 `update`，renderer/容器变化或离屏时调用
`dispose`；`virtual: true` 时使用 DOM pooling 保持容器 identity。

`onModelBuild` 报告 model version、row/column 总量、可见列数量、sort state 是否启用、是否直接复用
row model、row key 索引条目数，以及建模阶段 eager 创建的 row wrapper 数量。
`onCommit` 报告真实 input event timestamp（无原始输入的 mount/API commit 为 `undefined`）、handler、range
calculation、layout read 与 DOM commit 的单调时间点、当前二维 range、本次 commit 创建的 row wrapper 数量，
以及 Data Grid header/body 渲染区插入或移除的 DOM 子树节点数。观察区间在每次 commit 开始时重置，
不包含 commit 之间由公开查询方法创建的 wrapper，也不包含 empty slot 等外部投影变化。节点 churn 不等同于
Zeus effect 创建或释放数量。
`commitEndTime` 是 renderer commit 边界，发生在 diagnostics 遍历之前。`MutationObserver.takeRecords()` 与
Node tree 计数记在 `diagnosticsEndTime`，不计入 renderer commit 区间。诊断遍历时长不能当成生产 pool 或
wrapper 成本，也不应进入生产 bench 主指标。
`measureNodeChurn` 默认 `true`。设为 `false` 时不创建 MutationObserver、不遍历 Node tree，
`createdNodeCount` / `removedNodeCount` 为 0，且 `diagnosticsEndTime === commitEndTime`。这是诊断 A/B
开关，不是生产 renderer 模式；生产 bench 主指标不得依赖它。切换该字段必须替换整个 `diagnostics` 对象。
每次 commit 创建时固化是否计量 churn；替换 `diagnostics` 对象会丢弃尚未 finalize 的 in-flight sample，
后续 commit 一律按新对象的设置处理。
若延迟完成的 data commit 已完成 DOM reconciliation，Data Grid 会在后续同步调用开始前先生成独立
sample，避免后一次调用的 timing 覆盖前一次 DOM churn。若多次调用仍处于同一个外层 reactive batch，
DOM 尚未提交，则它们会合并为一个 sample，并保留全部 layout read 区间、最新二维 range 和累计 DOM
churn。

### Renderer / WC Host 边界

Renderer 生命周期协议与 DOM 分离。`DataGridCellRendererAdapter` 的容器类型是泛型值，因此 core
只比较容器 identity，不读取、创建或移除 DOM，也不解析 React/Vue VNode。框架适配器负责把自己的
handle 绑定到容器：

```ts
interface DataGridCellRenderer<TRow, TValue, THandle, TContainer> {
  mount(
    container: TContainer,
    input: DataGridCellRendererInput<TRow, TValue>,
  ): THandle
  update(handle: THandle, input: DataGridCellRendererInput<TRow, TValue>): void
  dispose(handle: THandle): void
}

interface DataGridCellRendererAdapter<TRow, TValue, TContainer> {
  reconcile(
    slots: readonly DataGridCellRendererSlot<TRow, TValue, TContainer>[],
  ): void
  clear(): void
  dispose(): void
}
```

`reconcile()` 按 row/column key 复用 handle；renderer 或容器变化先释放旧 owner；`clear()` 释放当前
可见 handle 但允许 custom element 再次连接，`dispose()` 永久关闭 adapter。重复 key 或重复容器会在
挂载前抛错，挂载中途失败会清理本次新建 handle。

`createDataGridHostAdapter` 是 Web Component 的最小连接层。它只负责 viewport
`connect`/`disconnect`、取消 `DataGridRangeUpdateScheduler` 待处理帧，以及断开时调用 renderer
`clear()`；range 计算、布局读取、DOM reconciliation 仍由各自的 model/controller/renderer 负责。
`disconnect()` 会尝试完成全部清理并重新抛出首个错误，断开后可再次 `connect()`。

### 组件方法

行窗口方法：

```ts
getRange(): DataGridVirtualRange
getItems(): DataGridVirtualItem[]
getTotalSize(): number
scrollToIndex(index: number, align?: VirtualScrollAlign): void
scrollToOffset(offset: number): void
measure(index?: number, size?: number): void
resetMeasurements(): void
```

列窗口方法：

```ts
getColumnRange(): DataGridColumnVirtualRange
getColumnItems(): DataGridColumnVirtualItem[]
getTotalColumnSize(): number
scrollToColumn(index: number, align?: VirtualScrollAlign): void
```

数据、状态与交互方法：

```ts
setRows(rows: DataGridRowData[]): void
setColumns(columns: DataGridColumn[]): void
getRows(): DataGridRow[]
getColumns(): NormalizedDataGridColumn[]
getVisibleRows(): DataGridRow[]
getSelection(): DataGridSelectionState
setSelection(keys: DataGridRowKey[]): void
clearSelection(): void
toggleRowSelection(key: DataGridRowKey): void
setSort(columnId: string, direction?: DataGridSortDirection, nativeEvent?: Event): void
clearSort(): void
getSort(): DataGridSortState | undefined
resizeColumn(columnId: string, width: number, nativeEvent?: Event): void
resetColumnWidths(): void
getColumnWidths(): Record<string, number>
setActiveCell(rowKey: DataGridRowKey, columnId: string, nativeEvent?: Event): void
getActiveCell(): DataGridActiveCell | undefined
moveActiveCell(key: DataGridNavigationKey, nativeEvent?: Event): void
focusCell(rowKey: DataGridRowKey, columnId: string): void
focusActiveCell(): void
refreshViewport(): void
```

### 事件与插槽

事件：`range-change`、`scroll-offset-change`、`viewport-resize`、
`selection-change`、`sort-change`、`row-action`、`cell-action`、
`column-resize-start`、`column-resize`、`column-resize-end`、
`active-cell-change`。

`range-change` 保持原有纵向语义，只报告行窗口。横向窗口变化会触发重渲染，消费者通过
`getColumnRange()` 和 `getColumnItems()` 读取当前列窗口。

唯一公开插槽是 `empty`。

### 二维虚拟化契约

- `virtual=false` 时渲染全部行和全部可见列。
- `virtual=true` 时渲染行窗口与列窗口的笛卡尔积。固定行高且允许槽位复用时，行 DOM 容量为
  `min(行数, ceil(viewportHeight / rowHeight) + 2 * overscan + 1)`；边界处以有效的额外 overscan 行
  补足容量，避免整行与部分行之间滚动、滚至首尾时销毁再创建槽位。`getRange()` 的可见 `start/end`
  不变，`overscanStart/overscanEnd`、`getItems()` 和 `range-change` 包含整个渲染窗口；额外行使用真实
  key、内容和 ARIA 索引。测量行高后回到常规范围与按数据 key 协调，重置测量后恢复固定容量。
- 行对象缓存仅保留 128 个槽位，命中时复用 wrapper；淘汰或源行对象替换时新建 wrapper，不改写外部保留的旧对象。
- 列偏移使用前缀宽度表与二分查找，范围查询为 `O(log n)`。
- 真实 `clientWidth` 不可用时使用 `640px` fallback，避免宽表首帧完整渲染。
- DOM 单元格数量受 viewport 与 overscan 控制，不随总行列数线性增长。
- `aria-colindex`、active cell 和键盘导航始终使用可见列集合中的真实索引。

### 列虚拟化内核

```ts
createDataGridColumnVirtualizer(options: {
  columns: NormalizedDataGridColumn[]
  overscan?: number
}): DataGridColumnVirtualizer

interface DataGridColumnVirtualizer {
  getSnapshot(scrollOffset: number, viewportSize: number): DataGridColumnVirtualSnapshot
  getRange(scrollOffset: number, viewportSize: number): DataGridColumnVirtualRange
  getItems(range: DataGridColumnVirtualRange): DataGridColumnVirtualItem[]
  getTotalSize(): number
  getOffsetForIndex(
    index: number,
    align?: VirtualScrollAlign,
    viewportSize?: number,
  ): number
}
```

相关公共类型：`DataGridColumnVirtualRange`、`DataGridColumnVirtualItem`、
`DataGridColumnVirtualSnapshot`、`DataGridColumnVirtualizerOptions`、
`DataGridColumnVirtualizer`。

## AI Headless V2：`@zeus-web/ai-*`

状态：**API proposed**，六个包均已纳入发布矩阵，beta 阶段可破坏性变更。设计与验收见
[docs/ai-headless-v2](../ai-headless-v2/implementation-status.md)。依赖方向：
`ai-core` ← `ai-adapters` / `ai-primitives` ← `ai-react` / `ai-vue` / `ai-wc`；React、Vue 只是各自适配器的可选
peer，`ai-wc` 不依赖任何框架（由 `pnpm ai:pack-check` 校验）。

### `@zeus-web/genui`

状态：MVP 实验包，不承诺向后兼容。实现 A2UI 1.0 的 Zeus 子集，提供受信目录、
JSON Pointer 数据绑定、Surface 生命周期和按需注册的 `zw-genui-surface`。

入口：

- `@zeus-web/genui`
- `@zeus-web/genui/wc`

根入口值：`createGenUiController`、`BASIC_CATALOG_ID`、`ZEUS_CATALOG_ID`、`tokens`、`pointer`。

根入口类型：`AgentActionEnvelope`、`CreateSurfacePayload`、`Diagnostic`、`GenUiController`、
`GenUiControllerOptions`、`GenUiSurfaceBinding`、`GenUiSurfaceElement`、`JsonObject`、
`JsonPrimitive`、`JsonValue`、`Result`、`SurfaceId`。

`./wc` 值：`defineGenUiElements`、`mountSurface`。

```ts
function createGenUiController(
  options?: GenUiControllerOptions,
): GenUiController
function defineGenUiElements(registry?: CustomElementRegistry): void
function mountSurface(
  element: GenUiSurfaceElement,
  controller: GenUiController,
  surfaceId: SurfaceId,
): Result<() => void>
```

`GenUiController` 提供 `createSurface`、`mount`、`applyMessage`、`updateData`、
`dispatchAction` 与幂等 `dispose`。宿主通过单一对象 property
`binding = { controller, surfaceId }` 挂载 `zw-genui-surface`；元素在 disconnect 或换绑时
释放当次挂载，宿主持有并销毁 controller。Data Model 更新只写受影响路径，
输入控件保持 DOM、焦点、选区和输入法组合态。

### `@zeus-web/ai-core`

零依赖、无 DOM 的领域、协议、Store 与控制器。

| 分组     | 主要导出                                                                                                                                                                                                                                                                                                                                                                            |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 领域类型 | `Conversation`、`Message`、`ContentPart`、`Execution`、`ExecutionStep`、`ToolInvocation`、`ApprovalRequest`、`Artifact`、`AssetRef`、`ChangeSet`、`Workspace`                                                                                                                                                                                                                       |
| 状态机   | `canTransitionExecution`、`canResolveApproval`、`canTransitionChangeSet`、`isExecutionTerminal`                                                                                                                                                                                                                                                                                     |
| 协议     | `DomainEvent`、`AnyDomainEvent`、`validateDomainEvent`、`Command`、`CommandAck`、`createCommand`、`createIdempotencyTracker`、`readIgnorableExtension`、`SUPPORTED_EVENT_SCHEMA_VERSIONS`                                                                                                                                                                                           |
| Store    | `createAiStore(options): AiStore`（`ingest`、`subscribe(selector, listener, equal?)`、`getSyncState`、`loadSnapshot`、`loadHostSnapshot`、`exportSnapshot`）、`AiState`、`EntityMap`、`validateSnapshot`                                                                                                                                                                            |
| 选择器   | `selectConversationTimeline`、`selectExecutionSteps`、`selectStepTree`、`selectStepChildIds`、`selectPendingApprovals`、`selectMessageText`、`shallowArrayEqual`                                                                                                                                                                                                                    |
| 控制器   | `createAiSession`、`createComposerController`、`createConversationController`、`createStreamingText`、`createTimelineController`、`createExecutionController`、`createApprovalController`、`createRunSwitcher`、`createWorkspaceController`、`createReviewController`、`createChangeSetActions`、`createTestReportController`、`createArtifactController`、`selectMessageCitations` |
| 工具     | `parseUnifiedDiff`、`toSideBySide`、`pageHunks`、`classifyPreview`、`safeExternalUrl`、`parseTestReport`                                                                                                                                                                                                                                                                            |
| Host     | `AiHostAdapter`、`createMockHost`、`createReplayHost`、`createEventFactory`、`SCENARIO_FIXTURES`                                                                                                                                                                                                                                                                                    |
| 迁移     | `importLegacyChat`、`importLegacyAgentRun`                                                                                                                                                                                                                                                                                                                                          |

`AiState` 的实体集合是 `EntityMap<T>`（`get` / `has` / `keys` / `values` / `entries` / `size` / `toJSON`），不是
普通对象；索引（`conversationMessageIds`、`executionStepIds`）与 `cursors` 是只读 record。控制器统一接口：

```ts
interface Controller<TView> {
  getSnapshot(): Readonly<TView>
  subscribe<T>(
    selector: (view: Readonly<TView>) => T,
    listener: (value: T) => void,
    equal?: (a: T, b: T) => boolean,
  ): () => void
  dispose(): void // 只释放自身订阅，从不取消 Host 任务
  readonly disposed: boolean
}
```

### `@zeus-web/ai-adapters`

`createSseHostAdapter({ baseUrl, fetch?, headers?, reconnect?, sleep? })`、
`createWebSocketHostAdapter({ url, createSocket?, reconnect?, requestTimeoutMs?, loadAsset? })`、
`AiTransportError`（`code`、`retryable`、`status?`）、`createSseParser`、`createSequenceGuard`。

### `@zeus-web/ai-primitives`

框架无关的 part（`attrs` + 中性事件 `on` + 纯文本 `text`）与共享视图：`getComposerParts`、`createCombobox`、
`createContextPicker`、`getTimelineParts`、`getMessageParts`、`getApprovalPromptParts`、`getRunSwitcherParts`、
`createTreeController`、`diffRows`、`buildFileTree` 等；`parseMarkdown`（安全 AST）、`sanitizeHref`、`describePart`、
`createRendererRegistry<TNode>`、`redactPreview`；视图 `composerView`、`timelineView`、`messageView`、
`approvalPromptView`、`diffView` 等；`AiLocale` / `EN_LOCALE` / `createLocale`。
子入口 `./extensions`：`createVoiceInput`、`createAudioPlayback`、`getThinkingSummaryParts`、`formatUsage`、
`createCommandPalette`、`groupRunsForBoard`。

### `@zeus-web/ai-react`

Hooks：`useController`、`useAiState`、`useOwnedController`、`useOptionalController`、`useIds`、
`AiSessionProvider` / `useAiSession`。组件：`AiComposer`、`AiMessageTimeline`、`AiMessage`、`AiMessageContent`、
`AiAssetImage`、`AiCitationList`、`AiArtifactPreview`、`AiConversationList`、`AiExecutionStatus`、`AiStepList`、
`AiPlanOutline`、`AiStep`、`AiToolInvocation`、`AiApprovalPrompt`、`AiRunSwitcher`、`AiWorkspacePicker`、
`AiFileChangeTree`、`AiDiffViewer`、`AiHunkComments`、`AiTestReport`、`AiChangesetActions`；`renderView`、`toReactProps`。

### `@zeus-web/ai-vue`

Composables：`useController`、`useAiState`、`useOwnedController`、`useIds`、`provideAiSession` / `useAiSession`。
组件同 React（scoped slots：`toolbar`、`message`、`block`、`actions`、`step`、`hunk-actions`）；`renderView`、`toVueProps`。

### `@zeus-web/ai-wc`

按需注册函数 `defineAiComposer`、`defineAiMessageTimeline`、`defineAiMessage`、`defineAiCitationList`、
`defineAiArtifactPreview`、`defineAiConversationList`、`defineAiExecutionStatus`、`defineAiStepList`、`defineAiStep`、
`defineAiToolInvocation`、`defineAiApprovalPrompt`、`defineAiRunSwitcher`、`defineAiWorkspacePicker`、
`defineAiFileChangeTree`、`defineAiDiffViewer`、`defineAiTestReport`、`defineAiChangesetActions`、`defineAiElements`；
子入口 `./define`（客户端，副作用注册全部）。元素 `zw-ai-*` 只通过 DOM property 接收控制器与数据；事件
`zw-ai-dismiss`、`zw-ai-select` 不携带敏感数据。

## `@zeus-web/registry`

Source component registry plus the third-party author contract.

### 根入口 API

`Registry` / `RegistryItem` / `RegistryFile` / `RegistryAuthor` 类型；`validateRegistry`（返回
`{ valid, errors, diagnostics }`）。registry manifest 当前为 `schemaVersion: 2`，`license`（SPDX 形状）与
`authors`（至少一条，`name` 必填，`url` 需 http(s)）为必填；`schemaVersion: 1` 显式拒绝，不做静默迁移。

### `./schema` API

`RegistryManifest`、`RegistryAuthor`、`RegistryValidationResult`、`AuthorDiagnostic`、`validateRegistry`。

### `./author` API

第三方作者契约（详见 `docs/internal/authoring-sdk.md`）：

- 常量：`authorContractVersion`、`pluginApiVersion`、`authorZeusBaselineVersion`、`reservedTagPrefix`。
- 校验：`validateComponentPackage`、`validateOutputPluginMetadata`。
- 插件产物：`createAuthorPluginReport`、`createAuthorPluginAsset`。
- 类型：`AuthorPackageJson`、`AuthorPackageMetadata`、`AuthorOutputPluginMetadata`、`AuthorComponentManifest`、
  `AuthorCustomElementsManifest`、`AuthorComponentPackageInput`、`AuthorDiagnostic`、`AuthorValidationResult`。

诊断统一为 `{ code, path, message }`，`path` 是 JSON path（如 `exports["./wc/auto"]`、`components[1].tag`）。
组件包必须声明 WC 入口、`./wc/auto`、`./custom-elements.json`、`./zeus.components.json` 四个必需导出，
可选 `./react` / `./vue` wrapper；`files` 只允许 `dist`；`peerDependencies["@zeus-js/zeus"]` 必须精确 pin。
