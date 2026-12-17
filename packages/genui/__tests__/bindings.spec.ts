/* eslint-disable no-restricted-globals */
import type { GenUiController } from '../src'

import { afterEach, describe, expect, it } from 'vitest'
import {
  BASIC_CATALOG_ID,
  createGenUiController,
  ZEUS_CATALOG_ID,
} from '../src'

const SURFACE = 'binding-cases'

function mount() {
  const controller = createGenUiController()
  const container = document.createElement('div')
  document.body.append(container)
  expect(
    controller.createSurface({
      surfaceId: SURFACE,
      catalogId: BASIC_CATALOG_ID,
      components: [
        { id: 'root', component: 'Column', children: ['metric', 'chart'] },
        {
          id: 'metric',
          component: 'Metric',
          '@catalogId': ZEUS_CATALOG_ID,
          label: { '@path': '/labels/metric' },
          unit: { '@path': '/labels/unit' },
          value: { '@path': '/reading' },
        },
        {
          id: 'chart',
          component: 'LineChart',
          '@catalogId': ZEUS_CATALOG_ID,
          label: { '@path': '/labels/chart' },
          points: { '@path': '/points' },
        },
      ],
      dataModel: {
        labels: { metric: '内存', unit: '%', chart: '趋势' },
        reading: 50,
        points: [
          { t: 0, y: 1 },
          { t: 1000, y: 2 },
        ],
      },
    }).ok,
  ).toBe(true)
  expect(controller.mount(SURFACE, container).ok).toBe(true)
  return { controller, container }
}

function cleanup(controller: GenUiController): void {
  controller.dispose()
  document.body.replaceChildren()
}

afterEach(() => {
  document.body.replaceChildren()
})

describe('path-bound display fields', () => {
  it('keeps the unit binding when readings disappear and return', async () => {
    const { controller, container } = mount()
    const selector = '[data-zw-genui="metric-unit"]'
    const unit = container.querySelector(selector)
    for (const reading of [null, 0, null, 4.6]) {
      controller.updateData(SURFACE, '/reading', reading)
      await Promise.resolve()
      if (reading === null) {
        controller.updateData(SURFACE, '/labels/unit', 'GiB')
        await Promise.resolve()
      }
      expect(container.querySelector(selector)).toBe(unit)
      expect(unit?.textContent).toBe(reading === null ? '' : 'GiB')
    }
    cleanup(controller)
  })

  it('renders and updates Metric.unit through its binding', async () => {
    const { controller, container } = mount()
    const unit = container.querySelector(
      '[data-zw-genui="metric-unit"]',
    ) as HTMLElement
    expect(unit.textContent).toBe('%')
    controller.updateData(SURFACE, '/labels/unit', 'GiB')
    await Promise.resolve()
    expect(unit.textContent).toBe('GiB')
    cleanup(controller)
  })

  it('renders and updates a bound LineChart.label', async () => {
    const { controller, container } = mount()
    const caption = container.querySelector(
      '[data-zw-genui="chart-caption"]',
    ) as HTMLElement
    expect(caption.textContent).toBe('趋势')
    controller.updateData(SURFACE, '/labels/chart', '内存趋势')
    await Promise.resolve()
    expect(caption.textContent).toBe('内存趋势')
    cleanup(controller)
  })

  it('ignores a ready callback from an older TextField binding generation', async () => {
    const gates: Array<() => void> = []
    if (!customElements.get('zw-input')) {
      customElements.define(
        'zw-input',
        class extends HTMLElement {
          componentOnReady(): Promise<void> {
            return new Promise(resolve => {
              gates.push(resolve)
            })
          }
        },
      )
    }
    const controller = createGenUiController()
    const container = document.createElement('div')
    document.body.append(container)
    expect(
      controller.createSurface({
        surfaceId: 'input-generation',
        catalogId: BASIC_CATALOG_ID,
        components: [
          { id: 'root', component: 'Column', children: ['note'] },
          {
            id: 'note',
            component: 'TextField',
            label: '备注',
            value: { '@path': '/note' },
          },
        ],
        dataModel: { note: '' },
      }).ok,
    ).toBe(true)

    expect(controller.mount('input-generation', container).ok).toBe(true)
    const host = container.querySelector('zw-input') as HTMLElement
    const native = document.createElement('input')
    host.append(native)
    const listeners: string[] = []
    const add = native.addEventListener.bind(native)
    native.addEventListener = (
      type: string,
      listener: EventListenerOrEventListenerObject,
      opts?: boolean | AddEventListenerOptions,
    ) => {
      listeners.push(type)
      add(type, listener, opts)
    }

    controller.applyMessage({
      version: '1.0',
      updateComponents: {
        surfaceId: 'input-generation',
        components: [
          {
            id: 'note',
            component: 'TextField',
            label: '新备注',
            value: { '@path': '/note' },
          },
        ],
      },
    })
    gates[0]()
    await Promise.resolve()
    expect(listeners).toEqual([])
    gates[1]()
    await Promise.resolve()
    expect(listeners).toEqual(['compositionstart', 'compositionend'])
    cleanup(controller)
  })
})
