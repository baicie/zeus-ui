/**
 * 隔离消费项目里的真实 tarball 入口。
 *
 * 这里只 import 已安装进 `node_modules` 的 tarball 包（不存在任何 workspace
 * 别名或源文件路径）：dialog 的 WC 注册入口与 themes 的真实样式表。缺失任一
 * tarball 或其 exports 目标，本模块会在构建或加载阶段直接失败。
 */
import '@zeus-web/dialog/wc/auto'
import '@zeus-web/themes/default.css'
import './style.css'

interface ReadyElement extends HTMLElement {
  componentOnReady?: () => Promise<unknown>
}

interface ConsumerDialogElement extends ReadyElement {
  show: () => void
  close: () => void
}

interface ConsumerFixtureState {
  ready: boolean
  error?: string
  changes: boolean[]
  tags: boolean[]
}

declare global {
  interface Window {
    __consumerFixture?: ConsumerFixtureState
  }
}

const TAGS = [
  'zw-dialog',
  'zw-dialog-overlay',
  'zw-dialog-content',
  'zw-dialog-title',
  'zw-dialog-close',
]

const changes: boolean[] = []
const initialTags = TAGS.map(tag => Boolean(customElements.get(tag)))

function element(tag: string): ReadyElement {
  return document.createElement(tag) as ReadyElement
}

async function boot(): Promise<void> {
  await Promise.all(TAGS.map(tag => customElements.whenDefined(tag)))
  const app = document.querySelector<HTMLElement>('#app')
  const trigger = document.querySelector<HTMLButtonElement>('#open-dialog')
  if (!app || !trigger) throw new Error('fixture markup is incomplete')

  const dialog = element('zw-dialog') as ConsumerDialogElement
  const overlay = element('zw-dialog-overlay')
  const content = element('zw-dialog-content')
  const title = element('zw-dialog-title')
  const close = element('zw-dialog-close')
  title.textContent = 'Tarball dialog'
  const field = document.createElement('input')
  field.setAttribute('data-testid', 'dialog-field')

  app.append(dialog)
  await dialog.componentOnReady?.()
  dialog.append(overlay, content)
  await Promise.all([
    overlay.componentOnReady?.(),
    content.componentOnReady?.(),
  ])
  content.append(title, field, close)
  await Promise.all([title.componentOnReady?.(), close.componentOnReady?.()])

  dialog.addEventListener('open-change', (event: Event) => {
    if (event.target !== dialog) return
    const detail = (event as CustomEvent<{ open: boolean }>).detail
    changes.push(Boolean(detail?.open))
  })
  trigger.addEventListener('click', () => dialog.show())

  window.__consumerFixture = {
    ready: true,
    changes,
    tags: TAGS.map(tag => Boolean(customElements.get(tag))),
  }
}

window.__consumerFixture = { ready: false, changes, tags: initialTags }
void boot().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  window.__consumerFixture = {
    ready: false,
    changes,
    tags: initialTags,
    error: message,
  }
})
