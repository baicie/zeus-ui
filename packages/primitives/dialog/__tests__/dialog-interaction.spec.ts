import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

import { afterEach, beforeAll, describe, expect, it } from 'vitest'

/**
 * The dialog's state model, exercised through its public surface.
 *
 * These are the rules the R6 review found broken, written down so they stay
 * fixed:
 *
 * - an uncontrolled dialog owns its state and reports every change;
 * - a controlled dialog (one whose `open` was set before setup) reports and
 *   never writes — the owner decides;
 * - Escape, the close control and the backdrop all go through `setOpen`, so a
 *   dialog can be closed and reopened by any of them, any number of times;
 * - opening by any route publishes `open = true` so callers can read it.
 *
 * Focus behaviour needs a layout engine and lives in the browser gate; this
 * file covers the state machine, which is where the defects were.
 */

const workspaceRoot = existsSync(resolve(process.cwd(), 'pnpm-workspace.yaml'))
  ? process.cwd()
  : resolve(process.cwd(), '../../..')
const distPath = resolve(
  workspaceRoot,
  'packages/primitives/dialog/dist/wc/auto.js',
)

interface RuntimeDialog extends HTMLElement {
  open?: boolean
  modal?: boolean
  show: () => void
  close: () => void
  componentOnReady: () => Promise<RuntimeDialog>
}

function tick(): Promise<void> {
  return Promise.resolve().then(
    () => new Promise(resolve => setTimeout(resolve, 0)),
  )
}

async function waitForParts(): Promise<void> {
  await Promise.all([
    customElements.whenDefined('zw-dialog'),
    customElements.whenDefined('zw-dialog-content'),
    customElements.whenDefined('zw-dialog-close'),
  ])
}

interface Mounted {
  dialog: RuntimeDialog
  content: HTMLElement & { componentOnReady?: () => Promise<unknown> }
  changes: boolean[]
}

/**
 * A dialog with a close control and one focusable, attached in that order.
 *
 * `open` decides the mode, and the distinction is made the way an owner makes
 * it: writing the property before the element is connected means "controlled".
 */
async function mount(
  options: { open?: boolean; defaultOpen?: boolean; modal?: boolean } = {},
  parent: HTMLElement = document.body,
): Promise<Mounted> {
  await waitForParts()
  const dialog = document.createElement('zw-dialog') as RuntimeDialog
  if (options.open !== undefined) dialog.open = options.open
  if (options.defaultOpen) dialog.setAttribute('default-open', '')
  parent.append(dialog)
  await dialog.componentOnReady()
  if (options.modal === false) {
    dialog.modal = false
    await tick()
  }

  const content = document.createElement('zw-dialog-content') as HTMLElement & {
    componentOnReady?: () => Promise<unknown>
  }
  const close = document.createElement('zw-dialog-close')
  content.append(
    Object.assign(document.createElement('button'), { textContent: 'Inside' }),
    close,
  )
  dialog.append(content)
  await content.componentOnReady?.()
  await tick()

  const changes: boolean[] = []
  dialog.addEventListener('open-change', (event: Event) => {
    if (event.target !== dialog) return
    changes.push((event as CustomEvent<{ open: boolean }>).detail.open)
  })
  return { dialog, content, changes }
}

function state(dialog: RuntimeDialog): string | null {
  return dialog.getAttribute('data-state')
}

function pointerDownOutside(): void {
  document.body.dispatchEvent(
    new PointerEvent('pointerdown', { bubbles: true }),
  )
}

function pressEscape(target: EventTarget = document.body): void {
  target.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    }),
  )
}

function pressKey(
  target: EventTarget,
  key: string,
  init: KeyboardEventInit = {},
): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    ...init,
  })
  target.dispatchEvent(event)
  return event
}

beforeAll(async () => {
  /*
   * jsdom has no layout engine: every `getBoundingClientRect` /
   * `getClientRects` call reports an empty box, so the dialog's reachability
   * filter would drop every control. The browser gate runs the same rules
   * against real layout; here the stub only gives jsdom's elements a box.
   */
  Element.prototype.getClientRects = function getClientRects() {
    return [{ width: 1, height: 1 } as DOMRect] as unknown as DOMRectList
  }
  await import(distPath)
})

afterEach(async () => {
  document.body.replaceChildren()
  await tick()
})

describe('uncontrolled dialog', () => {
  it('opens from its state and reports once', async () => {
    const { dialog, changes } = await mount()

    expect(state(dialog)).toBe('closed')
    /*
     * An uncontrolled dialog leaves `open` alone until something changes it.
     * The state lives in `data-state`; `open` is the *controlled* input, and
     * `undefined` is what tells an owner it is not controlling this element.
     * See `packages/primitives/__tests__/boolean-default-state-runtime.spec.ts`,
     * which asserts the same contract for every boolean primitive.
     */
    expect(dialog.open).toBeUndefined()

    dialog.show()
    await tick()

    expect(state(dialog)).toBe('open')
    expect(changes).toEqual([true])
  })

  it.each([
    { isComposing: true, keyCode: 27 },
    { isComposing: false, keyCode: 229 },
  ])('leaves Escape to the IME during composition (%o)', async init => {
    const { dialog, changes } = await mount({ defaultOpen: true })
    const key = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
      isComposing: init.isComposing,
      keyCode: init.keyCode,
    })
    dialog.dispatchEvent(key)
    await tick()
    expect(key.defaultPrevented).toBe(false)
    expect(state(dialog)).toBe('open')
    expect(changes).toEqual([])

    pressEscape(dialog)
    await tick()
    expect(state(dialog)).toBe('closed')
    expect(changes).toEqual([false])
  })

  it('closes on Escape when it opened itself, and reopens afterwards', async () => {
    const { dialog, changes } = await mount()
    dialog.show()
    await tick()

    pressEscape()
    await tick()
    expect(state(dialog)).toBe('closed')
    expect(changes).toEqual([true, false])

    // The defect the review recorded as "cannot be reopened": a second open
    // after a close left `data-state` at `closed`.
    dialog.show()
    await tick()
    expect(state(dialog)).toBe('open')
    expect(changes).toEqual([true, false, true])
  })

  it('closes on the backdrop and reopens afterwards', async () => {
    const { dialog, changes } = await mount()
    dialog.show()
    await tick()

    pointerDownOutside()
    await tick()
    expect(state(dialog)).toBe('closed')

    dialog.show()
    await tick()
    expect(state(dialog)).toBe('open')
    expect(changes).toEqual([true, false, true])
  })

  it('closes through the close control and reopens afterwards', async () => {
    const { dialog, changes } = await mount()
    dialog.show()
    await tick()

    dialog
      .querySelector('zw-dialog-close button')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await tick()
    expect(state(dialog)).toBe('closed')

    dialog.show()
    await tick()
    expect(state(dialog)).toBe('open')
    expect(changes).toEqual([true, false, true])
  })

  it('honours an owner write to `open` after setup', async () => {
    const { dialog } = await mount()

    // Uncontrolled does not mean read-only: an owner that never declared the
    // prop can still drive the element, and that write is a command.
    dialog.open = true
    await tick()
    expect(state(dialog)).toBe('open')

    dialog.open = false
    await tick()
    expect(state(dialog)).toBe('closed')
  })

  it('stays uncontrolled after a disconnect and reconnect', async () => {
    /*
     * A projection rebuild re-runs setup. The element has by then written its
     * own `open`, so a mode derived from `props.open !== undefined` would flip
     * to controlled and the dialog would report closes without applying them.
     * The mode is recorded on the element precisely so this cannot happen.
     */
    const { dialog } = await mount()
    dialog.show()
    await tick()
    expect(state(dialog)).toBe('open')

    const parent = dialog.parentElement!
    const park = document.createElement('div')
    document.body.append(park)
    park.append(dialog)
    await tick()
    parent.append(dialog)
    await tick()

    pressEscape()
    await tick()
    expect(state(dialog)).toBe('closed')

    dialog.show()
    await tick()
    expect(state(dialog)).toBe('open')
  })

  it('starts open with defaultOpen and reports nothing until asked', async () => {
    const { dialog, changes } = await mount({ defaultOpen: true })

    expect(state(dialog)).toBe('open')
    expect(dialog.open).toBeUndefined()
    expect(changes).toEqual([])
  })
})

describe('controlled dialog', () => {
  it('lets a nested control consume its own Escape before asking the dialog to close', async () => {
    const { content, changes } = await mount({ open: true })
    const button = content.querySelector('button')!
    button.addEventListener('keydown', event => event.preventDefault(), {
      once: true,
    })
    pressEscape(button)
    await tick()
    expect(changes).toEqual([])

    pressEscape(button)
    await tick()
    expect(changes).toEqual([false])
  })

  it('reports Escape but does not close itself', async () => {
    const { dialog, changes } = await mount({ open: false })
    dialog.open = true
    await tick()

    pressEscape()
    await tick()

    // The owner has not written `false`, so the dialog is still open. This is
    // the whole point of controlled: the component asked, and waited.
    expect(state(dialog)).toBe('open')
    expect(changes).toEqual([false])
  })

  it('closes when the owner writes false, and opens again when it writes true', async () => {
    const { dialog } = await mount({ open: true })
    expect(state(dialog)).toBe('open')

    dialog.open = false
    await tick()
    expect(state(dialog)).toBe('closed')

    dialog.open = true
    await tick()
    expect(state(dialog)).toBe('open')
  })

  it('never writes the prop it was given', async () => {
    const { dialog } = await mount({ open: true })

    pressEscape()
    await tick()
    pointerDownOutside()
    await tick()

    // A component that wrote `open` here would have made itself uncontrolled
    // mid-flight, and the owner's next render would fight it.
    expect(dialog.open).toBe(true)
  })
})

describe('nested dialogs and the shared registry', () => {
  interface DialogRegistry {
    stack: symbol[]
    consumed: WeakSet<Event>
  }

  function registry(): DialogRegistry {
    const key = Symbol.for('@zeus-web/dialog/consumed-escapes')
    return (
      globalThis as typeof globalThis & {
        [key]?: DialogRegistry
      }
    )[key]!
  }

  it('closes only the topmost dialog and unwinds its stack token', async () => {
    const outer = await mount({ defaultOpen: true })
    const inner = await mount({ defaultOpen: true }, outer.content)
    expect(registry().stack).toHaveLength(2)

    const firstEscape = pressKey(document.body, 'Escape')
    await tick()

    expect(state(inner.dialog)).toBe('closed')
    expect(state(outer.dialog)).toBe('open')
    expect(inner.changes).toEqual([false])
    expect(outer.changes).toEqual([])
    expect(registry().stack).toHaveLength(1)
    expect(registry().consumed.has(firstEscape)).toBe(true)

    const secondEscape = pressKey(document.body, 'Escape')
    await tick()

    expect(state(outer.dialog)).toBe('closed')
    expect(outer.changes).toEqual([false])
    expect(registry().stack).toEqual([])
    expect(registry().consumed.has(secondEscape)).toBe(true)
  })

  it('removes a disconnected dialog token so the dialog underneath answers', async () => {
    const outer = await mount({ defaultOpen: true })
    const inner = await mount({ defaultOpen: true }, outer.content)
    expect(registry().stack).toHaveLength(2)

    inner.dialog.remove()
    await tick()
    expect(registry().stack).toHaveLength(1)

    pressEscape()
    await tick()
    expect(state(outer.dialog)).toBe('closed')
    expect(outer.changes).toEqual([false])
    expect(registry().stack).toEqual([])
  })
})

describe('dialog focus and composition', () => {
  it('keeps a modal focused in its panel and wraps Tab and Shift+Tab', async () => {
    const { dialog, content } = await mount({ defaultOpen: true })
    const inside = content.querySelector('button')!
    const close = content.querySelector('zw-dialog-close button')!
    await tick()
    await tick()

    expect(document.activeElement).toBe(inside)

    const backward = pressKey(inside, 'Tab', { shiftKey: true })
    expect(backward.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(close)

    const forward = pressKey(close, 'Tab')
    expect(forward.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(inside)

    const outside = document.createElement('button')
    document.body.append(outside)
    outside.focus()
    expect(document.activeElement).toBe(inside)

    pressEscape(outside)
    await tick()
    expect(state(dialog)).toBe('closed')
  })

  it('lets a non-modal dialog lose focus and does not trap Tab', async () => {
    const { content } = await mount({ defaultOpen: true, modal: false })
    const inside = content.querySelector('button')!
    const outside = document.createElement('button')
    document.body.append(outside)
    await tick()
    await tick()

    expect(document.activeElement).toBe(inside)

    outside.focus()
    expect(document.activeElement).toBe(outside)

    const event = pressKey(outside, 'Tab')
    expect(event.defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(outside)
  })

  it('ignores Escape during composition and closes on the press after compositionend', async () => {
    const { dialog, content, changes } = await mount({ defaultOpen: true })
    const input = document.createElement('input')
    content.append(input)
    await tick()
    input.focus()

    input.dispatchEvent(new Event('compositionstart', { bubbles: true }))
    const during = pressKey(input, 'Escape')
    await tick()
    expect(during.isComposing).toBe(false)
    expect(during.defaultPrevented).toBe(false)
    expect(state(dialog)).toBe('open')
    expect(changes).toEqual([])

    input.dispatchEvent(new Event('compositionend', { bubbles: true }))
    pressEscape(input)
    await tick()
    expect(state(dialog)).toBe('closed')
    expect(changes).toEqual([false])
  })
})
