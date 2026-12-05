/* eslint-disable no-restricted-globals */
import { describe, expect, it } from 'vitest'
import {
  A2UI_SCHEMA_SNAPSHOT,
  BASIC_CATALOG_ID,
  createGenUiController,
  GENUI_LIMITS,
  ZEUS_CATALOG_ID,
} from '../src'
import { parseEnvelope } from '../src/protocol'

function baseComponents() {
  return [
    { id: 'root', component: 'Column', children: ['a'] },
    { id: 'a', component: 'Text', text: 'ok' },
  ]
}

function create(components: unknown[] = baseComponents()) {
  return {
    version: '1.0',
    createSurface: {
      surfaceId: 'limits',
      catalogId: BASIC_CATALOG_ID,
      components,
    },
  }
}

describe('a2ui schema validation', () => {
  it('pins the upstream snapshot and rejects schema-invalid known fields', () => {
    expect(A2UI_SCHEMA_SNAPSHOT).toBe(
      '07cedd297cea06a0c0a6ce29469e222b893884c9',
    )
    const message = create()
    ;(message.createSurface.components[1] as { text: unknown }).text = 42
    const parsed = parseEnvelope(message)
    expect(parsed.ok).toBe(false)
    if (parsed.ok) throw new Error('expected rejection')
    expect(parsed.error.code).toBe('GENUI_SCHEMA_INVALID')
  })

  it('accepts the local Zeus catalog only with an explicit @catalogId', () => {
    const missingCatalog = create([
      { id: 'root', component: 'Column', children: ['a'] },
      { id: 'a', component: 'Metric', label: 'x', value: { '@path': '/x' } },
    ])
    expect(parseEnvelope(missingCatalog).ok).toBe(false)

    const explicit = create([
      { id: 'root', component: 'Column', children: ['a'] },
      {
        id: 'a',
        component: 'Metric',
        '@catalogId': ZEUS_CATALOG_ID,
        label: 'x',
        value: { '@path': '/x' },
      },
    ])
    expect(parseEnvelope(explicit).ok).toBe(true)
  })

  it('keeps unknown component IDs for the local downgrade path', () => {
    const unknown = {
      version: '1.0',
      updateComponents: {
        surfaceId: 'limits',
        components: [
          { id: 'root', component: 'Column', children: ['x'] },
          { id: 'x', component: 'UnregisteredControl', text: 'unknown' },
        ],
      },
    }
    const parsed = parseEnvelope(unknown)
    expect(parsed.ok).toBe(true)
  })
})

describe('bounded input', () => {
  it('rejects an envelope over the serialized byte limit', () => {
    const message = create()
    ;(message.createSurface.components[1] as { text: string }).text =
      'x'.repeat(GENUI_LIMITS.maxMessageBytes)
    const parsed = parseEnvelope(message)
    expect(parsed.ok).toBe(false)
    if (parsed.ok) throw new Error('expected rejection')
    expect(parsed.error.code).toBe('GENUI_STRING_LIMIT')
  })

  it('rejects too many components before doing graph work', () => {
    const components = [
      { id: 'root', component: 'Column', children: [] },
      ...Array.from({ length: GENUI_LIMITS.maxComponents }, (_, index) => ({
        id: `c${index}`,
        component: 'Text',
        text: String(index),
      })),
    ]
    const parsed = createGenUiController().createSurface({
      surfaceId: 'too-many',
      catalogId: BASIC_CATALOG_ID,
      components,
    })
    expect(parsed.ok).toBe(false)
    if (parsed.ok) throw new Error('expected rejection')
    expect(parsed.error.code).toBe('GENUI_COMPONENT_LIMIT')
  })

  it('rejects a graph deeper than the limit without mutating the surface', () => {
    const components: Array<{
      id: string
      component: string
      children: string[]
    }> = [{ id: 'root', component: 'Column', children: [] }]
    for (let index = 0; index < GENUI_LIMITS.maxGraphDepth + 1; index += 1) {
      components.push({
        id: `n${index}`,
        component: 'Column',
        children: index === GENUI_LIMITS.maxGraphDepth ? [] : [`n${index + 1}`],
      })
    }
    ;(components[0] as { children: string[] }).children = ['n0']
    const controller = createGenUiController()
    expect(
      controller.createSurface({
        surfaceId: 'deep',
        catalogId: BASIC_CATALOG_ID,
        components,
      }).ok,
    ).toBe(false)
    controller.dispose()
  })

  it('bounds table rows, chart points and log entries with path diagnostics', async () => {
    const diagnostics: string[] = []
    const watched = createGenUiController({
      onDiagnostic: diagnostic => diagnostics.push(diagnostic.code),
    })
    expect(
      watched.createSurface({
        surfaceId: 'bounded',
        catalogId: BASIC_CATALOG_ID,
        components: [
          {
            id: 'root',
            component: 'Column',
            children: ['table', 'chart', 'log'],
          },
          {
            id: 'table',
            component: 'Table',
            '@catalogId': ZEUS_CATALOG_ID,
            columns: [{ field: 'name', header: 'Name' }],
            rows: { '@path': '/rows' },
          },
          {
            id: 'chart',
            component: 'LineChart',
            '@catalogId': ZEUS_CATALOG_ID,
            label: 'Trend',
            points: { '@path': '/points' },
          },
          {
            id: 'log',
            component: 'LogViewer',
            '@catalogId': ZEUS_CATALOG_ID,
            entries: { '@path': '/logs' },
          },
        ],
        dataModel: { rows: [], points: [], logs: [] },
      }).ok,
    ).toBe(true)
    const secondContainer = document.createElement('div')
    document.body.append(secondContainer)
    expect(watched.mount('bounded', secondContainer).ok).toBe(true)
    expect(
      watched.updateData(
        'bounded',
        '/rows',
        Array.from({ length: GENUI_LIMITS.maxTableRows + 1 }, (_, index) => ({
          id: String(index),
          name: `row-${index}`,
        })),
      ).ok,
    ).toBe(true)
    expect(
      watched.updateData(
        'bounded',
        '/points',
        Array.from({ length: GENUI_LIMITS.maxChartPoints + 1 }, (_, index) => ({
          t: index,
          y: index,
        })),
      ).ok,
    ).toBe(true)
    expect(
      watched.updateData(
        'bounded',
        '/logs',
        Array.from({ length: GENUI_LIMITS.maxLogEntries + 1 }, (_, index) => ({
          id: `l${index}`,
          text: `line ${index}`,
        })),
      ).ok,
    ).toBe(true)
    await Promise.resolve()
    expect(diagnostics).toEqual(
      expect.arrayContaining([
        'GENUI_TABLE_ROW_LIMIT',
        'GENUI_CHART_LIMIT',
        'GENUI_LOG_LIMIT',
      ]),
    )
    watched.dispose()
  })
})

describe('official schema intent', () => {
  it('rejects a binding shape that the upstream schema does not allow', () => {
    const message = create([
      { id: 'root', component: 'Column', children: ['a'] },
      { id: 'a', component: 'Text', text: { path: '/x' } },
    ])
    const parsed = parseEnvelope(message)
    expect(parsed.ok).toBe(false)
    if (parsed.ok) throw new Error('expected rejection')
    expect(parsed.error.code).toBe('GENUI_SCHEMA_INVALID')
  })

  it('rejects a basic component carrying a field outside its catalog branch', () => {
    const message = create([
      { id: 'root', component: 'Column', children: ['a'] },
      { id: 'a', component: 'Text', text: 'ok', extra: true },
    ])
    const parsed = parseEnvelope(message)
    expect(parsed.ok).toBe(false)
    if (parsed.ok) throw new Error('expected rejection')
    expect(parsed.error.code).toBe('GENUI_SCHEMA_INVALID')
    expect(parsed.error.path).toContain('/createSurface/components/1')
  })
})
