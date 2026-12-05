import type { ButtonElement } from '@zeus-web/button'
import type { InputElement } from '@zeus-web/input'
/* eslint-disable no-restricted-globals */
import type { GenUiController } from '../src'

import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  BASIC_CATALOG_ID,
  createGenUiController,
  ZEUS_CATALOG_ID,
} from '../src'

const workspaceRoot = existsSync(resolve(process.cwd(), 'pnpm-workspace.yaml'))
  ? process.cwd()
  : resolve(process.cwd(), '../../../..')

function dist(tag: string, path: string): string {
  return resolve(workspaceRoot, 'packages', path, 'dist', 'wc', tag)
}

const BOUNDARY = {
  version: '1.0',
  createSurface: {
    surfaceId: 'resource-example',
    catalogId: BASIC_CATALOG_ID,
    components: [
      {
        id: 'root',
        component: 'Column',
        children: ['reading', 'note', 'mirror', 'refresh'],
      },
      {
        id: 'reading',
        component: 'Metric',
        '@catalogId': ZEUS_CATALOG_ID,
        label: '内存占用',
        unit: '%',
        value: { '@path': '/display/memory' },
      },
      {
        id: 'note',
        component: 'TextField',
        label: '本地备注',
        value: { '@path': '/form/note' },
      },
      {
        id: 'mirror',
        component: 'Text',
        text: { '@path': '/form/note' },
      },
      {
        id: 'refresh',
        component: 'Button',
        variant: 'primary',
        child: 'refresh-label',
        action: {
          event: { name: 'refresh_inspector', context: {} },
        },
      },
      {
        id: 'refresh-label',
        component: 'Text',
        text: '刷新',
      },
    ],
    dataModel: {
      display: { memory: 50, disk: 75 },
      form: { note: '' },
    },
  },
}

function mountFixture(onAction: (action: unknown) => void): {
  controller: GenUiController
  container: HTMLElement
} {
  const controller = createGenUiController({ onAction })
  const created = controller.createSurface(BOUNDARY.createSurface)
  expect(created.ok).toBe(true)
  const container = document.createElement('div')
  document.body.append(container)
  const mounted = controller.mount('resource-example', container)
  expect(mounted.ok).toBe(true)
  return { controller, container }
}

function inputOf(container: HTMLElement): {
  host: InputElement
  native: HTMLInputElement
} {
  const host = container.querySelector('zw-input') as InputElement | null
  if (!host) throw new Error('missing zw-input')
  const native = host.querySelector('input')
  if (!native) throw new Error('missing native input')
  return { host, native }
}

async function nextRender(): Promise<void> {
  await Promise.resolve()
  await new Promise(resolveNext => setTimeout(resolveNext, 0))
}

async function ready(container: HTMLElement): Promise<void> {
  await customElements.whenDefined('zw-input')
  await customElements.whenDefined('zw-button')
  await nextRender()
  const input = container.querySelector('zw-input') as InputElement | null
  if (input) {
    const wait = (
      input as InputElement & {
        componentOnReady?: () => Promise<unknown>
      }
    ).componentOnReady
    if (typeof wait === 'function') await wait.call(input)
  }
  const button = container.querySelector('zw-button') as ButtonElement | null
  if (button) {
    const wait = (
      button as ButtonElement & {
        componentOnReady?: () => Promise<unknown>
      }
    ).componentOnReady
    if (typeof wait === 'function') await wait.call(button)
  }
  await nextRender()
}

beforeAll(async () => {
  await import(dist('auto.js', 'primitives/input'))
  await import(dist('auto.js', 'primitives/button'))
})

afterEach(() => {
  document.body.replaceChildren()
})

describe('server resource card', () => {
  it('updates the reading without replacing the focused input', async () => {
    const { controller, container } = mountFixture(() => {})
    await ready(container)
    const { native } = inputOf(container)
    native.focus()
    native.value = '值班'
    native.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await nextRender()

    const node = native
    native.setSelectionRange(1, 2)
    const patched = controller.updateData(
      'resource-example',
      '/display/memory',
      63,
    )
    expect(patched.ok).toBe(true)
    await nextRender()

    expect(container.querySelector('zw-input input')).toBe(node)
    expect(native.value).toBe('值班')
    expect(document.activeElement).toBe(native)
    expect([native.selectionStart, native.selectionEnd]).toEqual([1, 2])
    expect(container.textContent).toContain('63')
    expect(container.textContent).toContain('值班')
    controller.dispose()
  })

  it('sends exactly one action for one accepted press', async () => {
    const onAction = vi.fn()
    const diagnostics: string[] = []
    const controller = createGenUiController({
      onAction,
      onDiagnostic: diagnostic => diagnostics.push(diagnostic.code),
    })
    expect(controller.createSurface(BOUNDARY.createSurface).ok).toBe(true)
    const container = document.createElement('div')
    document.body.append(container)
    expect(controller.mount('resource-example', container).ok).toBe(true)
    await ready(container)
    const button = container.querySelector(
      'zw-button[data-zw-genui-id="refresh"] button',
    )
    if (!button) throw new Error('missing refresh button')
    const host = button.closest('zw-button')
    if (!host) throw new Error('missing zw-button host')
    let presses = 0
    let clicks = 0
    host.addEventListener('press', () => {
      presses += 1
    })
    button.addEventListener('click', () => {
      clicks += 1
    })
    ;(button as HTMLButtonElement).click()
    await nextRender()
    expect({ clicks, presses }).toEqual({ clicks: 1, presses: 1 })
    expect(diagnostics).toEqual([])
    expect(onAction).toHaveBeenCalledTimes(1)
    const direct = controller.dispatchAction('resource-example', 'refresh')
    expect(direct.ok).toBe(true)
    expect(onAction).toHaveBeenCalledTimes(2)
    const action = onAction.mock.calls[0][0] as {
      action: { name: string; sourceComponentId: string; context: object }
    }
    expect(action.action.name).toBe('refresh_inspector')
    expect(action.action.sourceComponentId).toBe('refresh')
    expect(action.action.context).toEqual({})
    controller.dispose()
  })

  it('leaves the previous view intact when a message is invalid', async () => {
    const { controller, container } = mountFixture(() => {})
    const before = container.innerHTML
    const invalid = controller.applyMessage({
      version: '1.0',
      updateComponents: {
        surfaceId: 'resource-example',
        components: [
          {
            id: 'root',
            component: 'Column',
            children: ['root'],
          },
        ],
      },
    })
    expect(invalid.ok).toBe(false)
    expect(container.innerHTML).toBe(before)
    controller.dispose()
  })

  it('does not let disposed controllers keep owning the DOM', async () => {
    const { controller, container } = mountFixture(() => {})
    controller.dispose()
    controller.dispose()
    expect(container.querySelector('[data-zw-genui-surface]')).toBeNull()
    const blocked = controller.updateData(
      'resource-example',
      '/display/memory',
      1,
    )
    expect(blocked.ok).toBe(false)
  })

  it('releases created instances and listeners when mount reconciliation fails', () => {
    const onAction = vi.fn()
    const controller = createGenUiController({ onAction })
    expect(controller.createSurface(BOUNDARY.createSurface).ok).toBe(true)
    const container = document.createElement('div')
    document.body.append(container)

    const originalAppend = Element.prototype.append
    let captured: HTMLElement | null = null
    Element.prototype.append = function (...nodes: (Node | string)[]) {
      for (const node of nodes) {
        if (node instanceof Element && node.tagName === 'ZW-BUTTON') {
          captured = node as HTMLElement
          throw new Error('factory failed after registering its listener')
        }
      }
      return originalAppend.apply(this, nodes as never[])
    }
    try {
      const mounted = controller.mount('resource-example', container)
      expect(mounted.ok).toBe(false)
      if (mounted.ok) throw new Error('expected mount to fail')
      expect(mounted.error.code).toBe('GENUI_RENDER_FAILED')
    } finally {
      Element.prototype.append = originalAppend
    }

    expect(container.querySelector('[data-zw-genui-surface]')).toBeNull()
    expect(captured).not.toBeNull()
    captured!.dispatchEvent(new CustomEvent('press'))
    expect(onAction).not.toHaveBeenCalled()
    controller.dispose()
    controller.dispose()
  })
})
