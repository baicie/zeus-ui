import type { Page } from '@playwright/test'

import { expect as expectPage } from '@playwright/test'
import { describe, expect, it } from 'vitest'
import { BROWSERS, openStory, pageErrors } from './browser'

function host(page: Page) {
  return page.getByTestId('genui-host')
}

async function openGenUi(page: Page): Promise<void> {
  await page.waitForFunction(
    () =>
      typeof (window as unknown as { __genuiDemo?: unknown }).__genuiDemo ===
      'object',
  )
}

describe.each(BROWSERS)('genui resource card · %s', engine => {
  it('keeps the note node, focus and selection while a data patch lands', async () => {
    const page = await openStory(engine, 'genui')
    await openGenUi(page)
    const field = page.getByRole('textbox', { name: '本地备注' })
    await field.fill('值班中')
    await field.evaluate(element => {
      const input = element as HTMLInputElement
      input.dataset.identity = 'original'
      input.focus()
      input.setSelectionRange(1, 2)
    })
    const before = await field.evaluate(element => ({
      value: (element as HTMLInputElement).value,
      start: (element as HTMLInputElement).selectionStart,
      end: (element as HTMLInputElement).selectionEnd,
      active: document.activeElement === element,
    }))
    expect(before).toEqual({
      value: '值班中',
      start: 1,
      end: 2,
      active: true,
    })
    await page.evaluate(() => {
      ;(
        window as unknown as { __genuiDemo: { resourceNext: () => void } }
      ).__genuiDemo.resourceNext()
    })
    await expectPage(host(page)).toContainText('63')
    await expectPage(host(page)).toContainText('值班中')
    const after = await field.evaluate(element => ({
      value: (element as HTMLInputElement).value,
      start: (element as HTMLInputElement).selectionStart,
      end: (element as HTMLInputElement).selectionEnd,
      active: document.activeElement === element,
      identity: (element as HTMLInputElement).dataset.identity,
    }))
    expect(after).toEqual({
      value: '值班中',
      start: 1,
      end: 2,
      active: true,
      identity: 'original',
    })
    await expectPage(page.getByTestId('genui-action-count')).toHaveText(/0/)
    expect(pageErrors(page), pageErrors(page).join('\n')).toEqual([])
    await page.context().close()
  })

  it('reports exactly one action from one refresh click', async () => {
    const page = await openStory(engine, 'genui')
    await openGenUi(page)
    await page.getByRole('button', { name: '刷新' }).click()
    await expectPage(page.getByTestId('genui-action-count')).toContainText('1')
    await page.getByRole('button', { name: '刷新' }).click()
    await expectPage(page.getByTestId('genui-action-count')).toContainText('2')
    expect(pageErrors(page), pageErrors(page).join('\n')).toEqual([])
    await page.context().close()
  })

  it('updates the catalog card and preserves orders', async () => {
    const page = await openStory(engine, 'genui')
    await openGenUi(page)
    await page.getByTestId('genui-catalog-message').click()
    const catalogHost = page.getByTestId('genui-catalog-host')
    await expectPage(catalogHost).toContainText('64')
    await expectPage(catalogHost.locator('zw-card')).toHaveCount(1)
    await expectPage(catalogHost.locator('zw-input')).toHaveCount(1)
    await expectPage(catalogHost.locator('zw-select')).toHaveCount(1)
    await expectPage(catalogHost.locator('zw-button')).toHaveCount(1)
    await expectPage(
      catalogHost.locator('[data-zw-genui="metric"]'),
    ).toHaveCount(1)
    await expectPage(
      catalogHost.locator('[data-zw-genui="table"]'),
    ).toHaveCount(1)
    await expectPage(
      catalogHost.locator('[data-zw-genui="line-chart"]'),
    ).toHaveCount(1)
    await expectPage(
      catalogHost.locator('[data-zw-genui="log-viewer"]'),
    ).toHaveCount(1)
    await expectPage(
      catalogHost.locator('[data-zw-genui="markdown"]'),
    ).toHaveCount(1)
    await expectPage(
      catalogHost.locator('[data-zw-genui="column"]'),
    ).toHaveCount(1)
    await expectPage(catalogHost.locator('[data-zw-genui="row"]')).toHaveCount(
      1,
    )

    const before = await page.evaluate(() => {
      const host = document.querySelector('[data-testid="genui-catalog-host"]')!
      const controls = host.querySelector(
        '[data-zw-genui-id="controls"]',
      ) as Element
      const first = controls.children[0] as HTMLElement
      const second = controls.children[1] as HTMLElement
      if (first) first.dataset.identityProbe = 'first'
      if (second) second.dataset.identityProbe = 'second'
      return {
        order: Array.from(controls.children).map(child =>
          child.getAttribute('data-zw-genui-id'),
        ),
        firstMarker: first?.dataset.identityProbe,
        secondMarker: second?.dataset.identityProbe,
      }
    })
    expect(before.order).toHaveLength(2)
    expect(before.firstMarker).toBe('first')
    expect(before.secondMarker).toBe('second')
    const targetOrder = [...before.order].reverse()
    const reordered = await page.evaluate(order => {
      const result = (
        window as unknown as {
          __genuiDemo: {
            apply: (message: unknown) => { ok: boolean }
          }
        }
      ).__genuiDemo.apply({
        version: '1.0',
        updateComponents: {
          surfaceId: 'catalog-example',
          components: [
            {
              id: 'controls',
              component: 'Row',
              children: order,
            },
          ],
        },
      })
      const host = document.querySelector('[data-testid="genui-catalog-host"]')!
      const controls = host.querySelector(
        '[data-zw-genui-id="controls"]',
      ) as Element
      return {
        ok: result.ok,
        order: Array.from(controls.children).map(child =>
          child.getAttribute('data-zw-genui-id'),
        ),
        markers: Array.from(controls.children).map(
          child => (child as HTMLElement).dataset.identityProbe,
        ),
      }
    }, targetOrder)
    expect(reordered).toEqual({
      ok: true,
      order: targetOrder,
      markers: targetOrder.map(id =>
        id === before.order[0] ? before.firstMarker : before.secondMarker,
      ),
    })

    const rejected = await page.evaluate(() => {
      const demo = (
        window as unknown as {
          __genuiDemo: {
            apply: (message: unknown) => { ok: boolean; message?: string }
          }
        }
      ).__genuiDemo
      return demo.apply({
        version: '1.0',
        updateComponents: {
          surfaceId: 'catalog-example',
          components: [
            { id: 'unknown-component', component: 'Markdown', text: '仍可用' },
            { id: 'a', component: 'Row', children: ['b'] },
            { id: 'b', component: 'Row', children: ['a'] },
          ],
        },
      })
    })
    expect(rejected.ok).toBe(false)
    await expectPage(page.getByTestId('genui-catalog-host')).toContainText(
      '本地示例',
    )
    expect(pageErrors(page), pageErrors(page).join('\n')).toEqual([])
    await page.context().close()
  })

  it('degrades only the unknown component and recovers on replacement', async () => {
    const page = await openStory(engine, 'genui')
    await openGenUi(page)
    const result = await page.evaluate(() => {
      const demo = (
        window as unknown as {
          __genuiDemo: {
            apply: (message: unknown) => { ok: boolean; message?: string }
          }
        }
      ).__genuiDemo
      return demo.apply({
        version: '1.0',
        updateComponents: {
          surfaceId: 'catalog-example',
          components: [
            {
              id: 'unknown-component',
              component: 'UnregisteredControl',
              text: '未知',
            },
            {
              id: 'root',
              component: 'Column',
              children: [
                'card',
                'note',
                'mirror',
                'controls',
                'table',
                'trend',
                'logs',
                'guide',
                'unknown-component',
              ],
            },
          ],
        },
      })
    })
    expect(result).toEqual({ ok: true })
    const host = page.getByTestId('genui-catalog-host')
    await expectPage(host).toContainText('未知组件')
    await expectPage(host).toContainText('已连接')
    const recovered = await page.evaluate(() => {
      const demo = (
        window as unknown as {
          __genuiDemo: {
            apply: (message: unknown) => { ok: boolean; message?: string }
          }
        }
      ).__genuiDemo
      return demo.apply({
        version: '1.0',
        updateComponents: {
          surfaceId: 'catalog-example',
          components: [
            {
              id: 'unknown-component',
              component: 'Markdown',
              '@catalogId':
                'https://github.com/baicie/zeus-ui/catalogs/genui/v1',
              text: '已恢复',
            },
          ],
        },
      })
    })
    expect(recovered).toEqual({ ok: true })
    await expectPage(host).toContainText('已恢复')
    expect(pageErrors(page), pageErrors(page).join('\n')).toEqual([])
    await page.context().close()
  })

  it('does not duplicate listeners for repeated identical messages', async () => {
    const page = await openStory(engine, 'genui')
    await openGenUi(page)
    const repeated = {
      version: '1.0',
      updateComponents: {
        surfaceId: 'catalog-example',
        components: [
          {
            id: 'controls',
            component: 'Row',
            children: ['filter', 'submit'],
          },
        ],
      },
    }
    const result = await page.evaluate(message => {
      const demo = (
        window as unknown as {
          __genuiDemo: {
            apply: (message: unknown) => { ok: boolean; message?: string }
          }
        }
      ).__genuiDemo
      return [demo.apply(message), demo.apply(message)]
    }, repeated)
    expect(result.every(entry => entry.ok)).toBe(true)
    await page.evaluate(() => {
      const host = document.querySelector('[data-testid="genui-catalog-host"]')!
      const button = host.querySelector(
        '[data-zw-genui-id="submit"]',
      ) as HTMLButtonElement
      button.dispatchEvent(
        new Event('press', { bubbles: true, composed: true }),
      )
    })
    await expectPage(page.getByTestId('genui-action-count')).toContainText('1')
    await page.context().close()
  })
})
