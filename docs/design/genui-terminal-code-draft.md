# Terminal 资源卡的刷新与会话交接

在 Terminal `f0bdfb04` 上，`runInspectorProbe(exec, { hostId, sessionId })` 先识别平台，再读取指标。`tauriInspectorExec` 在模块内保存最后一个 exec ID，`cancelLast()` 捕获它并调用 `session_exec_cancel`。因此同一 WebView 的 AI 卡片和 Inspector 面板必须共用一个探测所有者。把下面的 owner 放在两个面板与 React StrictMode 重挂载之外；两处都将刷新和清理交给它。若保留旧面板直接调用桥的 effect，它仍可能取消另一张卡片的请求。[探测](https://github.com/baicie/terminal/blob/f0bdfb04/packages/frontend/src/features/inspector/inspector-probe.ts) · [IPC 桥](https://github.com/baicie/terminal/blob/f0bdfb04/packages/frontend/src/features/inspector/tauri-inspector-exec.ts) · [原面板](https://github.com/baicie/terminal/blob/f0bdfb04/packages/frontend/src/layout/server-inspector-view.tsx)

## 宿主草案

拟放入 Terminal 的 `packages/frontend/src/features/genui/inspector-surface.ts`。`readActive()` 在调用时读取当前活动 tab、该 tab 的 host 和 `sessionIdForTab(tabId)`。目标缺失或结果区已关闭时返回 `null`。在资源卡或 Inspector 活动期间订阅宿主状态，任一身份变更即撤销旧绑定，避免快速切走又切回时 React 合并更新。每次打开结果生成新的 `surfaceId`，由首次打开的用户手势或原生 Inspector 按钮调用 `refreshCurrentHost()`。[右面板](https://github.com/baicie/terminal/blob/f0bdfb04/packages/frontend/src/layout/right-panel.tsx) · [后台会话映射](https://github.com/baicie/terminal/blob/f0bdfb04/packages/frontend/src/features/terminal/services/terminal-session-ids.ts)

```ts
import { runInspectorProbe } from '../inspector/inspector-probe'
import type {
  InspectorExec,
  InspectorOutcome,
} from '../inspector/inspector-probe'
import type { ProbeResult } from '../inspector/server-inspector'

interface Target {
  tabId: string
  hostId: string
  sessionId: string
}
type Failure = Extract<InspectorOutcome, { ok: false }>['reason']
type Publish = (
  phase: 'loading' | 'refreshing' | 'ready' | 'error',
  lastSuccess: ProbeResult | null,
  failure?: Failure,
) => void

function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

const noop = () => {}

export function createInspectorOwner(
  bridge: InspectorExec,
  readActive: () => Target | null,
) {
  let generation = 0
  let releaseCurrent = noop
  let drained = Promise.resolve()

  return function bind(
    { tabId, hostId, sessionId }: Target,
    surfaceId: string,
    publish: Publish,
  ) {
    releaseCurrent()
    const mine = ++generation
    let pending: Promise<void> | undefined
    let executing = false
    let last: ProbeResult | null = null

    function live() {
      if (mine !== generation) return false
      const active = readActive()
      return (
        active !== null &&
        active.tabId === tabId &&
        active.hostId === hostId &&
        active.sessionId === sessionId
      )
    }

    const guarded: InspectorExec = {
      exec(id, command, timeoutMs) {
        if (!live() || id !== sessionId)
          return Promise.reject(new Error('binding expired'))
        executing = true
        return bridge.exec(id, command, timeoutMs).finally(() => {
          executing = false
        })
      },
    }

    function accept(outcome: InspectorOutcome) {
      if (!live()) return
      if (!outcome.ok) return publish('error', last, outcome.reason)
      const result = outcome.result
      if (result.hostId !== hostId || result.sessionId !== sessionId)
        return publish('error', last, 'failed')
      last = result
      publish('ready', last)
    }

    function refreshCurrentHost(): Promise<void> {
      if (!live()) return Promise.resolve()
      if (pending) return pending
      const job = drained
        .then(() => {
          if (!live()) return
          return runInspectorProbe(guarded, { hostId, sessionId }).then(
            accept,
            () => {
              if (live()) publish('error', last, 'failed')
            },
          )
        })
        .finally(() => {
          pending = undefined
        })
      pending = job
      drained = job.then(noop, noop)
      publish(last === null ? 'loading' : 'refreshing', last)
      return job
    }

    function onAction(input: unknown): Promise<void> {
      if (
        !isRecord(input) ||
        input.version !== '1.0' ||
        !isRecord(input.action)
      )
        return Promise.resolve()
      const a = input.action
      if (
        a.name !== 'refresh_inspector' ||
        a.surfaceId !== surfaceId ||
        a.sourceComponentId !== 'refresh' ||
        typeof a.timestamp !== 'string' ||
        !isRecord(a.context) ||
        Object.keys(a.context).length !== 0
      )
        return Promise.resolve()
      return refreshCurrentHost()
    }

    function dispose() {
      if (mine !== generation) return
      ++generation
      releaseCurrent = noop
      last = null
      if (executing && bridge.cancelLast) {
        const cancel = bridge.cancelLast().catch(noop)
        drained = Promise.all([drained, cancel]).then(noop)
      }
    }
    releaseCurrent = dispose
    return { refreshCurrentHost, onAction, dispose }
  }
}
```

GenUI 只把本地 controller 的 `onAction` 接到当前 binding。刷新按钮来自宿主创建的固定组件定义。模型文本和通用消息总线没有这个回调；执行目标由 `readActive()` 和捕获的宿主身份决定。第一个点击在挂入或等待桥时就占用 `pending`，后续点击返回同一个 Promise。每个 exec 开始前再次检查代次，覆盖了平台检测完成和指标读取开始之间的取消窗口。

宿主的 `publish` 在 `ready` 将经过投影的指标写到 `/readings`，其余阶段只更新 `/status`。时间取 `lastSuccess.observedAt`，显示过期由现有 `isStale(lastSuccess, now)` 推导；错误文案按 `failure` 本地化。换 tab、断连、关闭结果和 React 清理均先 `dispose()`，再退订时钟和宿主监听、解除 WC binding、释放对应 controller。换目标后显示空闲入口，下一次读取由用户触发。旧 disposer 可以重复调用。[投影规则及状态表](./genui-implementation-handoff.md#3-terminal-绑定和数据投影)

## 用真实探测器做合成验证

以下 Node 测试使用真实两阶段探测器与解析器。可控桥记录每次 exec，让测试独立决定“原执行结束”和“取消返回”的顺序，覆盖会话切换时最容易遗漏的两个窗口。

```js
const test = require('node:test')
const assert = require('node:assert/strict')
const { createInspectorOwner } = require('./out/genui/inspector-surface.js')
const tick = () => new Promise(resolve => setImmediate(resolve))
const reply = stdout => ({ stdout, stderr: '', exitCode: 0 })

test('刷新合并、两阶段交接和迟到清理', async () => {
  const a = { tabId: 't1', hostId: 'h', sessionId: 's1' }
  const b = { tabId: 't1', hostId: 'h', sessionId: 's2' } // 原 tab 重连
  let active = a
  const calls = [],
    cancels = [],
    statesA = [],
    statesB = []
  const bind = createInspectorOwner(
    {
      exec: (id, command) =>
        new Promise(resolve => calls.push({ id, command, resolve })),
      cancelLast: () => new Promise(resolve => cancels.push(resolve)),
    },
    () => active,
  )
  const first = bind(a, 'A', (...s) => statesA.push(s))
  const action = {
    name: 'refresh_inspector',
    surfaceId: 'A',
    sourceComponentId: 'refresh',
    timestamp: '2026-12-04T00:00:00Z',
    context: {},
  }
  const click = patch =>
    first.onAction({ version: '1.0', action: { ...action, ...patch } })
  await first.onAction('refresh_inspector')
  for (const patch of [
    { name: 'exec' },
    { surfaceId: 'B' },
    { sourceComponentId: 'note' },
    { context: { sessionId: 's2' } },
  ])
    await click(patch)
  assert.equal(calls.length, 0)

  const old = first.refreshCurrentHost()
  assert.equal(click({}), old)
  await tick()
  assert.equal(calls[0].command, 'uname -s')
  active = b
  await click({}) // 绑定清理前，活动后台会话已改变
  const second = bind(b, 'B', (...s) => statesB.push(s))
  const next = second.refreshCurrentHost()
  assert.equal(second.refreshCurrentHost(), next)
  calls[0].resolve(reply('Linux'))
  await old
  assert.deepEqual(
    statesA.map(s => s[0]),
    ['loading'],
  )
  assert.deepEqual(
    calls.map(c => c.id),
    ['s1'],
  ) // A 的第二阶段被截断，B 尚在等取消
  cancels[0]()
  await tick()
  first.dispose()
  assert.equal(cancels.length, 1)
  calls[1].resolve(reply('Linux'))
  await tick()
  calls[2].resolve(reply('mem=1024 640'))
  await next
  assert.deepEqual(
    calls.map(c => c.id),
    ['s1', 's2', 's2'],
  )
  const reading = statesB[1][1]
  assert.equal(reading.metrics.memoryUsedBytes, 640)

  const failure = second.refreshCurrentHost()
  await tick()
  calls[3].resolve(reply('unknown'))
  await failure
  assert.deepEqual(statesB.at(-1), ['error', reading, 'unsupported-platform'])
  const late = second.refreshCurrentHost()
  await tick()
  calls[4].resolve(reply('Linux'))
  await tick()
  second.dispose()
  const fresh = bind(b, 'C', () => {}).refreshCurrentHost()
  cancels[1]()
  await tick()
  assert.equal(calls.length, 6) // 取消先返回，C 仍在等 B 的第二阶段结束
  calls[5].resolve(reply('mem=1024 900'))
  await late
  assert.deepEqual(
    statesB.map(s => s[0]),
    ['loading', 'ready', 'refreshing', 'error', 'refreshing'],
  )
  await tick()
  calls[6].resolve(reply('unknown'))
  await fresh
})
```

从 Zeus UI 根目录复验。命令从相邻 Terminal 的提交对象抽取两个既有源文件，临时编译后运行上面的测试；SSH、Tauri 与原生窗口另按主设计第 7 节复验。[桌面验收](./genui-mvp-ds41f-implementation.md)

````sh
(
  set -eu
  draft=$(mktemp -d)
  trap 'rm -rf "$draft"' EXIT
  mkdir -p "$draft/src/inspector" "$draft/src/genui"
  for name in inspector-probe server-inspector; do
    git -C ../terminal show "f0bdfb04:packages/frontend/src/features/inspector/$name.ts" > "$draft/src/inspector/$name.ts"
  done
  doc=docs/design/genui-terminal-code-draft.md
  awk '/^```ts$/{out=1; next} /^```$/{out=0} out' "$doc" > "$draft/src/genui/inspector-surface.ts"
  awk '/^```js$/{out=1; next} /^```$/{out=0} out' "$doc" > "$draft/owner.test.cjs"
  ./node_modules/.bin/tsc --ignoreConfig --strict --noUnusedLocals --noUnusedParameters --skipLibCheck --target es2020 --module commonjs \
    --rootDir "$draft/src" --outDir "$draft/out" "$draft/src/genui/inspector-surface.ts"
  node --test "$draft/owner.test.cjs"
)
````
