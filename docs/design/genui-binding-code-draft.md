# GenUI 路径绑定与受控输入代码草案

一条 `/cpu` 更新只应改变指标；用户正在输入的备注应保留原来的 `<input>`、选区和输入法组合状态。下文给出从已校验模型到这两个绑定点的 TypeScript 草案，供首轮实现和验收使用。协议校验、不可变写入和十二种组件的字段规则见[实施手册](./genui-implementation-handoff.md)与[组件目录契约](./genui-catalog-contract.md)。

## 1. 从一次数据提交找到需要更新的字段

每个 Surface 建一个 `createPathBindings`。`commit` 接收已隔离、校验完毕的不可变模型快照，以及本次可能受影响的最小公共路径。`/form/note` 的普通写入传 `['form', 'note']`；删除数组 `/rows/0` 会移动后续元素，传 `['rows']`；整根替换传 `[]`。上层在进入 `commit` 之前拒绝非法操作，省略的 wire `path` 也在此处归一到根。

相同指针共享一个浅层 Signal。按解码后的段比较，使 `/cpuTemp` 与 `/cpu` 相互独立。活跃路径数为 P、最大深度为 D 时，候选查找和投影合计为 O(P × D)。标量按 `Object.is` 比较，对象、数组依靠写入层保留未修改分支的引用。缺失字段的读取结果为 `undefined`，对应的订阅一直保留到绑定卸载。

下面三段顺序组成 `binding.ts`。响应式代码通过 UI 公共入口导入。[兼容包导出](../../packages/zeus-compat/src/index.ts) · [本仓公共 API 索引](../internal/packages.md)

```ts
import type { InputElement, InputEventMap } from '@zeus-web/input/wc'
import {
  batch,
  createEffect,
  createRoot,
  createSignal,
  onCleanup,
} from '@zeus-web/zeus-compat'

type Json = null | boolean | number | string | readonly Json[] | JsonObject
interface JsonObject {
  readonly [key: string]: Json
}
type Path = readonly string[]
type Stop = () => void

export function tokens(pointer: string): Path {
  if (pointer === '/') return []
  if (!pointer.startsWith('/') || /~(?![01])/.test(pointer))
    throw Error('非法绝对指针')
  return pointer
    .slice(1)
    .split('/')
    .map(s => s.replace(/~1/g, '/').replace(/~0/g, '~'))
}

function at(root: JsonObject, path: Path): Json | undefined {
  let value: Json = root
  for (const key of path) {
    if (value === null || typeof value !== 'object') return undefined
    if (Array.isArray(value) && !/^(0|[1-9]\d*)$/.test(key)) return undefined
    if (!Object.prototype.hasOwnProperty.call(value, key)) return undefined
    value = Array.isArray(value)
      ? value[Number(key)]
      : (value as JsonObject)[key]
  }
  return value
}

const prefix = (a: Path, b: Path) =>
  a.length <= b.length && a.every((k, i) => k === b[i])

export function createPathBindings(initial: JsonObject) {
  let model = initial
  function makeCell(pointer: string) {
    const path = tokens(pointer)
    let last = at(model, path)
    const [read, write] = createSignal(last)
    function refresh(next: JsonObject) {
      const value = at(next, path)
      if (Object.is(value, last)) return
      last = value
      write(value)
    }
    return { path, read, refresh, users: 0 }
  }
  const live = new Map<string, ReturnType<typeof makeCell>>()
  return {
    watch(pointer: string, paint: (value: Json | undefined) => void): Stop {
      return createRoot(dispose => {
        const cell = live.get(pointer) || makeCell(pointer)
        live.set(pointer, cell)
        cell.users++
        onCleanup(() => {
          if (--cell.users === 0) live.delete(pointer)
        })
        createEffect(() => paint(cell.read()))
        return dispose
      })
    },
    commit(next: JsonObject, changed: Path): void {
      batch(() => {
        model = next
        for (const entry of live.values()) {
          if (prefix(changed, entry.path) || prefix(entry.path, changed))
            entry.refresh(next)
        }
      })
    },
  }
}
```

## 2. 在同一个事件栈内接受输入

`zw-input` 使用 Light DOM。工厂在 `componentOnReady()` 完成、挂载身份仍有效时取得原生输入框，并将其实例传给 `bindTextField`。`value-change.detail` 含有 `value` 和 `nativeEvent`。派发该事件后，控件会立即重新读取受控 `.value`；候选文本也要在回调内同步回写宿主 property。[控件源码](../../packages/primitives/input/src/input.tsx) · [现有受控输入测试](../../packages/primitives/input/__tests__/input-runtime.spec.ts)

普通编辑同步写模型。组合期间，每个候选值只回写当前控件；其他来源对同路径的更新照常进入模型与 Signal，因此另一处文字仍能显示最新外部值。`compositionend` 从原生输入框读取**整个字段**，本次本地最终值覆盖组合期间的同路径冲突。紧随其后的同值 `input` 由写入层消重。不同字段的更新从一开始就不会触及此绑定。

本段演示可写字符串字段。目录工厂负责无障碍名称，以及缺值等待、类型错误、字段恢复时的可见状态。字面 `value` 使用实例内的编辑草稿。只更新 label 或收到相同定义时，保留已有 value 绑定和正在进行的编辑。[TextField 目录契约](./genui-catalog-contract.md)

```ts
export function bindTextField(
  host: InputElement,
  control: HTMLInputElement,
  paths: ReturnType<typeof createPathBindings>,
  pointer: string,
  writeText: (value: string) => void,
): Stop {
  let composing = false
  function accept(value: string) {
    if (host.value !== value) host.value = value
  }
  function start() {
    composing = true
  }
  function input(event: InputEventMap['value-change']) {
    const { value, nativeEvent } = event.detail
    if (nativeEvent.target !== control) return
    if ((nativeEvent as InputEvent).isComposing) composing = true
    accept(value)
    if (!composing) writeText(value)
  }
  function end() {
    if (!composing) return
    const value = control.value
    accept(value)
    composing = false
    writeText(value)
  }
  return createRoot(dispose => {
    control.addEventListener('compositionstart', start)
    control.addEventListener('compositionend', end)
    host.addEventListener('value-change', input)
    onCleanup(() => {
      host.removeEventListener('value-change', input)
      control.removeEventListener('compositionstart', start)
      control.removeEventListener('compositionend', end)
    })
    const stopPath = paths.watch(pointer, value => {
      if (!composing && typeof value === 'string') accept(value)
    })
    onCleanup(stopPath)
    return dispose
  })
}
```

## 3. 将 disposer 绑定到它拥有的挂载

每个 Surface 拥有一个 `createMountSlot()`。替换挂载时先发布新身份，再释放旧资源。每次返回的 `stop` 只释放自己的监听和节点；重复调用安全。`install` 同步返回清理函数，将已分配的资源登记在自己的 root 中。异步 `componentOnReady().then(...)` 在安装绑定前调用 `isCurrent()`。新挂载失败时，由工厂清理已创建的局部资源并报告主设计中的局部诊断。

对于同一挂载内的 `(id, catalogId, component)`，节点记录持有控件、原生节点和各字段的 disposer。数据 patch 只调用 `commit`；路径声明改变时，只释放并重建该字段的绑定。同父换序使用原记录，离开可达树、换类型或跨父重挂时释放旧记录。[挂载与树更新契约](./genui-mvp-ds41f-implementation.md#4-surface-状态api-与更新算法)

```ts
export function createMountSlot() {
  let active: Stop | undefined
  return function mount(install: (isCurrent: () => boolean) => Stop): Stop {
    const previous = active
    let closed = false
    let cleanup: Stop | undefined
    function stop() {
      if (closed) return
      closed = true
      if (active === stop) active = undefined
      if (cleanup) cleanup()
    }
    active = stop
    try {
      if (previous) previous()
      if (!closed) {
        cleanup = install(() => active === stop)
        if (closed) cleanup()
      }
    } catch (error) {
      stop()
      throw error
    }
    return stop
  }
}
```

## 4. 可复核的三个断言场景

下段为 `binding.spec.ts`。第一个用有共同字面前缀的字段、转义 key、数组移位和根替换检查通知范围。第二个挂载已构建的 `zw-input`，同时观察控件、镜像文本节点与模型。第三个保留旧挂载的 ready 检查和 disposer，在新挂载建立后分别调用。

```ts
import { defineCustomElements } from '@zeus-web/input/wc'
import { expect, it } from 'vitest'
import {
  bindTextField,
  createMountSlot,
  createPathBindings,
  tokens,
} from './binding'

it('按段刷新祖先、后代和移位的数组项', () => {
  const initial = {
    cpu: 1,
    cpuTemp: 20,
    rows: ['A', 'B'],
    'm/raw': { '~key': 1 },
  }
  const paths = createPathBindings(initial)
  const seen: unknown[] = []
  const stop = ['/cpuTemp', '/rows/1', '/m~1raw/~0key', '/cpu'].map(p =>
    paths.watch(p, x => {
      seen.push([p, x])
    }),
  )
  const parents: unknown[] = []
  const stopParent = paths.watch('/m~1raw', x => {
    parents.push(x)
  })
  seen.length = 0
  let model = Object.assign({}, initial, { cpu: 2 })
  paths.commit(model, tokens('/cpu'))
  model = Object.assign({}, model, { rows: ['B'] })
  paths.commit(model, tokens('/rows'))
  model = Object.assign({}, model, { 'm/raw': { '~key': 9 } })
  paths.commit(model, tokens('/m~1raw/~0key'))
  expect(parents).toEqual([{ '~key': 1 }, { '~key': 9 }])
  stopParent()
  model = Object.assign({}, model, { cpu: 3 })
  paths.commit(model, [])
  paths.commit(model, [])
  expect(seen).toEqual([
    ['/cpu', 2],
    ['/rows/1', undefined],
    ['/m~1raw/~0key', 9],
    ['/cpu', 3],
  ])
  stop.forEach(dispose => dispose())
  paths.commit(initial, [])
  expect(seen).toHaveLength(4)
})

it('已构建的 zw-input 可以接收受控回写并在组合结束后同步标签', async () => {
  defineCustomElements()
  const host = document.createElement('zw-input')
  document.body.append(host)
  await host.componentOnReady()
  const control = host.querySelector('input')!
  const label = document.createTextNode('')
  let model = { note: '原文', cpu: 1 }
  const paths = createPathBindings(model)
  function writeText(note: string) {
    if (model.note === note) return
    model = Object.assign({}, model, { note })
    paths.commit(model, tokens('/note'))
  }
  const stopLabel = paths.watch('/note', value => {
    label.data = String(value)
  })
  const stop = bindTextField(host, control, paths, '/note', writeText)
  function type(value: string, isComposing: boolean) {
    control.value = value
    control.dispatchEvent(
      new InputEvent('input', { bubbles: true, isComposing }),
    )
  }
  try {
    type('普通', false)
    expect([host.value, control.value, label.data]).toEqual([
      '普通',
      '普通',
      '普通',
    ])
    control.focus()
    control.setSelectionRange(0, 1)
    model = Object.assign({}, model, { cpu: 2 })
    paths.commit(model, tokens('/cpu'))
    expect(host.querySelector('input')).toBe(control)
    expect(document.activeElement).toBe(control)
    expect([control.selectionStart, control.selectionEnd]).toEqual([0, 1])
    control.dispatchEvent(new CompositionEvent('compositionstart'))
    type('普zh', true)
    writeText('外部更新')
    expect([control.value, label.data]).toEqual(['普zh', '外部更新'])
    control.value = '普中'
    control.dispatchEvent(
      new CompositionEvent('compositionend', { data: '中' }),
    )
    type('普中', false)
    expect([host.value, label.data]).toEqual(['普中', '普中'])
    writeText('更新二')
    expect(control.value).toBe('更新二')
    stop()
    stop()
    writeText('卸载后另一路订阅仍存活')
    expect(label.data).toBe('卸载后另一路订阅仍存活')
    expect(host.value).toBe('更新二')
    type('卸载后', false)
    expect(model.note).toBe('卸载后另一路订阅仍存活')
  } finally {
    stop()
    stopLabel()
    host.remove()
  }
})

it('过期的 ready 回调与 disposer 均无法作用于新挂载', () => {
  const mount = createMountSlot()
  const removed: string[] = []
  let readyA = () => true
  const a = mount(current => {
    readyA = current
    return () => {
      removed.push('A')
    }
  })
  const b = mount(() => () => {
    removed.push('B')
  })
  expect(readyA()).toBe(false)
  a()
  expect(removed).toEqual(['A'])
  b()
  b()
  expect(removed).toEqual(['A', 'B'])
})
```

在 `zeus-ui` 根目录运行下段即可提取文中的代码，使用当前工作区的类型和已构建 WC 做严格类型检查及 jsdom 测试。需要已安装依赖和 `packages/zeus-compat/dist`、`packages/primitives/input/dist/wc`；临时目录在运行结束后释放。

````sh
python3 - <<'PYTEST'
import json, re, subprocess, tempfile
from pathlib import Path

root = Path.cwd()
source = (root / 'docs/design/genui-binding-code-draft.md').read_text()
parts = re.findall(r'^```ts\n(.*?)^```$', source, re.M | re.S)
assert len(parts) == 4
entries = {
    '@zeus-web/input/wc': 'packages/primitives/input/dist/wc/index',
    '@zeus-web/zeus-compat': 'packages/zeus-compat/dist/index',
}
with tempfile.TemporaryDirectory() as tmp:
    work = Path(tmp)
    (work / 'node_modules').symlink_to(root / 'node_modules')
    (work / 'binding.ts').write_text('\n'.join(parts[:3]))
    (work / 'binding.spec.ts').write_text(parts[3])
    paths = {k: [str(root / (v + '.d.ts'))] for k, v in entries.items()}
    options = dict(strict=True, noEmit=True, skipLibCheck=True, module='ESNext',
                   moduleResolution='bundler', target='ES2016', paths=paths)
    (work / 'tsconfig.json').write_text(json.dumps({'compilerOptions': options}))
    aliases = {k: str(root / (v + '.js')) for k, v in entries.items()}
    for name in ['zeus', 'runtime-dom']:
        aliases['@zeus-js/' + name] = str(root / f'node_modules/@zeus-js/{name}/dist/{name}.esm-bundler.js')
    config = '''const alias = Object.entries(entries).map(([name, replacement]) =>
      ({ find: new RegExp('^' + name + '$'), replacement }))
    export default { resolve: { alias }, test: { environment: 'jsdom' } }'''
    (work / 'vitest.config.mjs').write_text('const entries = ' + json.dumps(aliases) + '\n' + config)
    for args in [['tsc', '-p', 'tsconfig.json'], ['vitest', 'run', 'binding.spec.ts']]:
        subprocess.run([root / 'node_modules/.bin' / args[0], *args[1:]], cwd=work, check=True)
PYTEST
````

**验证边界。** 该脚本检查路径通知、真实 WC 在 jsdom 中的同步受控回写、合成组合事件的冲突顺序和旧挂载释放。用户通过系统中文输入法选词、取消组合，同父移动后的焦点与选区，以及三端 Tauri WebView 的事件顺序，仍须在实现后用真实 GUI 记录并签收。[浏览器与桌面签收条件](./genui-mvp-ds41f-implementation.md#7-ds41-f-的实施顺序和签收条件)
