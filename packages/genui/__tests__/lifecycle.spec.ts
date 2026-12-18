// @vitest-environment jsdom

import type { NormalizedComponent } from '../src/catalog'
import type { SurfaceRuntime } from '../src/runtime'

import { afterEach, describe, expect, it } from 'vitest'
import { BASIC_CATALOG_ID, ZEUS_CATALOG_ID } from '../src/catalog'
import { fail, succeed } from '../src/diagnostic'
import { createInstance, disposeInstance, updateInstance } from '../src/dom'

function createRuntime(): {
  runtime: SurfaceRuntime
  watches: string[]
  diagnostics: string[]
} {
  const watches: string[] = []
  const diagnostics: string[] = []
  return {
    watches,
    diagnostics,
    runtime: {
      id: 'stale-update',
      catalogId: ZEUS_CATALOG_ID,
      document: globalThis.document,
      paths: {
        watch(pointer, paint) {
          watches.push(pointer)
          paint(pointer === '/reading' ? 26 : 'GiB')
          return () => {}
        },
        read: () => undefined,
        commit: () => {},
        getModel: () => ({}),
        dispose: () => {},
      },
      getDefinition: () => undefined,
      writePath: () => succeed(undefined),
      dispatchAction: () =>
        fail('GENUI_ACTION_SOURCE', 'disposed test runtime', {
          source: 'action',
        }),
      report: diagnostic => diagnostics.push(diagnostic.code),
    },
  }
}

function metricDefinition(
  value: NormalizedComponent['raw']['value'],
  unit: NormalizedComponent['raw']['unit'],
): NormalizedComponent {
  return {
    id: 'metric',
    component: 'Metric',
    catalogId: ZEUS_CATALOG_ID,
    raw: {
      id: 'metric',
      component: 'Metric',
      '@catalogId': ZEUS_CATALOG_ID,
      label: '内存',
      value,
      unit,
    },
    children: [],
    unknown: false,
  }
}

function cardDefinition(child: string): NormalizedComponent {
  return {
    id: 'card',
    component: 'Card',
    catalogId: BASIC_CATALOG_ID,
    raw: {
      id: 'card',
      component: 'Card',
      '@catalogId': BASIC_CATALOG_ID,
      child,
    },
    children: [child],
    unknown: false,
  }
}

afterEach(() => {
  globalThis.document.body.replaceChildren()
})

describe('disposed GenUI instances', () => {
  it('ignores a stale metric update after its card was disposed', () => {
    const { runtime, watches, diagnostics } = createRuntime()
    const card = createInstance(runtime, cardDefinition('metric'), null)
    const metric = createInstance(
      runtime,
      metricDefinition({ '@path': '/reading' }, { '@path': '/unit' }),
      'card',
    )
    card.children.set('metric', metric)
    card.childrenHost?.append(metric.element)
    globalThis.document.body.append(card.element)

    const initialWatches = watches.length
    expect(initialWatches).toBe(2)
    expect(metric.element.textContent).toBe('内存26 GiB')
    const staleMetricUpdate = metric.update
    const staleCardUpdate = card.update
    const previousCardDefinition = card.definition

    disposeInstance(card)
    expect(card.element.isConnected).toBe(false)
    expect(metric.element.isConnected).toBe(false)

    staleMetricUpdate(
      metricDefinition({ '@path': '/reading2' }, { '@path': '/unit2' }),
    )
    updateInstance(
      metric,
      metricDefinition({ '@path': '/reading3' }, { '@path': '/unit3' }),
    )
    staleCardUpdate(cardDefinition('other'))

    expect(watches).toHaveLength(initialWatches)
    expect(diagnostics).toEqual([])
    expect(metric.element.textContent).toBe('内存26 GiB')
    expect(metric.element.isConnected).toBe(false)
    expect(card.definition).toBe(previousCardDefinition)
  })
})
