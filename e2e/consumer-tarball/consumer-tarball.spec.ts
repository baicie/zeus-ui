/**
 * 隔离消费项目的浏览器断言（真实 tarball 入口 + 真实样式）。
 *
 * 由 `scripts/checks/release/check-ui-tarball-browser.ts` 在构建并启动隔离消费
 * 页后，以 `CONSUMER_TARBALL_URL` 指向该页运行。单独直接运行时缺少 URL 会抛错，
 * 绝不能静默跳过；浏览器缺失也由 `requireBrowsers` fail-closed 抛错。
 */
import type { Browser, BrowserType, Page } from '@playwright/test'

import { writeFileSync } from 'node:fs'
import process from 'node:process'

import { chromium, firefox, webkit } from '@playwright/test'
import { afterAll, describe, expect, it } from 'vitest'

import {
  executableFor,
  requireBrowsers,
} from '../../scripts/checks/ai/support/browsers'

interface EngineResult {
  engine: string
  status: 'passed' | 'failed'
  error?: string
}

interface FixtureState {
  ready: boolean
  error?: string
  changes: boolean[]
  tags: boolean[]
}

const ENGINES: Record<string, BrowserType> = { chromium, firefox, webkit }

const APP_URL = process.env.CONSUMER_TARBALL_URL
if (!APP_URL) {
  throw new Error(
    'CONSUMER_TARBALL_URL is required; run scripts/checks/release/check-ui-tarball-browser.ts to build and serve the isolated consumer project',
  )
}

const engines = requireBrowsers(process.env.CONSUMER_TARBALL_BROWSERS)
const results: EngineResult[] = []

afterAll(() => {
  const reportPath = process.env.CONSUMER_TARBALL_REPORT
  if (!reportPath) return
  writeFileSync(
    reportPath,
    `${JSON.stringify({ url: APP_URL, engines, results }, null, 2)}\n`,
  )
})

function fixtureState(page: Page): Promise<FixtureState | undefined> {
  return page.evaluate(() => {
    const state = (window as unknown as { __consumerFixture?: FixtureState })
      .__consumerFixture
    return state
      ? { ...state, changes: [...state.changes], tags: [...state.tags] }
      : undefined
  })
}

async function waitForChanges(page: Page, expected: number): Promise<void> {
  await page.waitForFunction((count: number) => {
    const state = (
      window as unknown as { __consumerFixture?: { changes: boolean[] } }
    ).__consumerFixture
    return Boolean(state && state.changes.length >= count)
  }, expected)
}

async function dialogChanges(page: Page): Promise<boolean[]> {
  return (await fixtureState(page))?.changes ?? []
}

async function waitForFocusInsideDialog(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const panel = document.querySelector('[role="dialog"]')
    return Boolean(panel && panel.contains(document.activeElement))
  })
}

describe.each(engines)('%s tarball consumer', engine => {
  it('loads the real tarball entry and CSS, then opens and closes the dialog', async () => {
    let browser: Browser | undefined
    const pageErrors: string[] = []
    try {
      browser = await ENGINES[engine]!.launch({
        headless: true,
        executablePath: executableFor(engine),
      })
      const page = await browser.newPage()
      page.on('pageerror', error => pageErrors.push(error.message))
      page.on('console', message => {
        if (message.type() === 'error') pageErrors.push(message.text())
      })

      await page.goto(APP_URL, { waitUntil: 'load' })
      await page.waitForFunction(() => {
        const state = (
          window as unknown as {
            __consumerFixture?: { ready: boolean; error?: string }
          }
        ).__consumerFixture
        return Boolean(state && (state.ready || state.error))
      })
      const booted = await fixtureState(page)
      if (booted?.error)
        throw new Error(`fixture failed to boot: ${booted.error}`)
      expect(booted?.ready).toBe(true)
      expect(booted?.tags.length).toBe(5)
      expect(booted?.tags.every(Boolean)).toBe(true)

      // 真实样式加载：themes tarball 的 token、fixture 样式与 Vite 输出的样式表。
      const styles = await page.evaluate(() => {
        const rootStyle = getComputedStyle(document.documentElement)
        const app = document.querySelector<HTMLElement>('#app')
        const appStyle = app ? getComputedStyle(app) : undefined
        const links = Array.from(
          document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'),
        ).map(link => ({
          href: link.getAttribute('href'),
          loaded: Boolean(link.sheet),
        }))
        return {
          themeRadius: rootStyle.getPropertyValue('--zw-radius-md').trim(),
          themeBackground: rootStyle.getPropertyValue('--zw-background').trim(),
          appPadding: appStyle?.paddingTop ?? '',
          appMarker:
            appStyle?.getPropertyValue('--consumer-fixture-marker').trim() ??
            '',
          links,
        }
      })
      expect(styles.themeRadius).not.toBe('')
      expect(styles.themeBackground).not.toBe('')
      expect(styles.appPadding).toBe('24px')
      expect(styles.appMarker).toBe('tarball-consumer-loaded')
      expect(styles.links.length).toBeGreaterThan(0)
      expect(styles.links.every(link => link.loaded)).toBe(true)

      const host = page.locator('zw-dialog')
      const trigger = page.locator('#open-dialog')
      const closeButton = page.locator('zw-dialog-close button')

      await page.waitForSelector('zw-dialog[data-state="closed"]')
      expect(await dialogChanges(page)).toEqual([])

      // 指针打开 → 焦点进入 dialog → Tab 不逃出 → Escape 关闭。
      await trigger.click()
      await page.waitForSelector('zw-dialog[data-state="open"]')
      await page.waitForSelector(
        'zw-dialog-content[data-state="open"]:not([hidden])',
      )
      await waitForFocusInsideDialog(page)
      await waitForChanges(page, 1)
      expect(await dialogChanges(page)).toEqual([true])

      await page.keyboard.press('Tab')
      expect(
        await page.evaluate(() => {
          const panel = document.querySelector('[role="dialog"]')
          return Boolean(panel && panel.contains(document.activeElement))
        }),
      ).toBe(true)

      await page.keyboard.press('Escape')
      await page.waitForSelector('zw-dialog[data-state="closed"]')
      await page.waitForSelector(
        'zw-dialog-content[data-state="closed"][hidden]',
      )
      await waitForChanges(page, 2)
      expect(await dialogChanges(page)).toEqual([true, false])

      // 键盘打开（Enter）→ 关闭按钮关闭 → 焦点回到打开前的触发器。
      await trigger.focus()
      await page.keyboard.press('Enter')
      await page.waitForSelector('zw-dialog[data-state="open"]')
      await waitForFocusInsideDialog(page)
      await waitForChanges(page, 3)
      expect(await dialogChanges(page)).toEqual([true, false, true])

      await closeButton.click()
      await page.waitForSelector('zw-dialog[data-state="closed"]')
      await page.waitForFunction(
        () => document.activeElement?.id === 'open-dialog',
      )
      await waitForChanges(page, 4)
      expect(await dialogChanges(page)).toEqual([true, false, true, false])
      expect(await host.getAttribute('data-state')).toBe('closed')
      expect(pageErrors).toEqual([])
      results.push({ engine, status: 'passed' })
    } catch (error) {
      results.push({ engine, status: 'failed', error: String(error) })
      throw error
    } finally {
      await browser?.close()
    }
  })
})
