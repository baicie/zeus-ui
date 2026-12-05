import type { ComponentInstance } from '../dom'
import type { SurfaceRuntime } from '../runtime'
import type { JsonValue } from '../types'

import { isRecord } from '../json'
import { GENUI_LIMITS } from '../limits'

interface Point {
  t: number
  y: number | null
}

export function mountLineChart(
  runtime: SurfaceRuntime,
  definition: Readonly<Record<string, JsonValue>>,
  instance: ComponentInstance,
): void {
  const document = runtime.document
  const figure = instance.element
  figure.setAttribute('data-zw-genui', 'line-chart')
  const caption = document.createElement('figcaption')
  caption.setAttribute('data-zw-genui', 'chart-caption')
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 320 120')
  svg.setAttribute('height', '120')
  svg.setAttribute('role', 'img')
  svg.style.width = '100%'
  const polyline = document.createElementNS(
    'http://www.w3.org/2000/svg',
    'polyline',
  )
  polyline.setAttribute('fill', 'none')
  polyline.setAttribute('stroke', '#0969da')
  polyline.setAttribute('stroke-width', '2')
  svg.append(polyline)
  const marker = document.createElementNS(
    'http://www.w3.org/2000/svg',
    'circle',
  )
  marker.setAttribute('r', '3')
  marker.setAttribute('fill', '#0969da')
  ;(marker as SVGElement).style.display = 'none'
  svg.append(marker)
  const summary = document.createElement('p')
  summary.setAttribute('data-zw-genui', 'chart-summary')
  figure.append(caption, svg, summary)

  const label = bindingPointer(definition.label)
  if (label === undefined) {
    caption.textContent = stringValue(definition.label)
  } else {
    instance.stops.push(
      runtime.paths.watch(label, value => {
        if (typeof value !== 'string') {
          runtime.report({
            code: 'GENUI_CHART_LABEL',
            message: 'LineChart.label 解析后必须是字符串',
            surfaceId: runtime.id,
            componentId: instance.id,
            path: label,
            source: 'render',
          })
          return
        }
        caption.textContent = value
      }),
    )
  }
  const points = definition.points
  if (!isPath(points)) return
  instance.stops.push(
    runtime.paths.watch(points['@path'], value => {
      const parsed = normalizePoints(value)
      if (!parsed.ok) {
        runtime.report({
          code: parsed.code,
          message: parsed.message,
          surfaceId: runtime.id,
          componentId: instance.id,
          path: points['@path'],
          source: 'render',
        })
        summary.textContent = parsed.message
        polyline.setAttribute('points', '')
        return
      }
      paint(parsed.value, polyline, marker, summary)
    }),
  )
}

function paint(
  points: readonly Point[],
  polyline: Element,
  marker: Element,
  summary: Element,
): void {
  if (points.length === 0) {
    summary.textContent = '暂无数据'
    polyline.setAttribute('points', '')
    ;(marker as SVGElement).style.display = 'none'
    return
  }
  const valid = points.filter(point => point.y !== null) as Array<{
    t: number
    y: number
  }>
  if (valid.length === 0) {
    summary.textContent = '暂无数据'
    polyline.setAttribute('points', '')
    ;(marker as SVGElement).style.display = 'none'
    return
  }
  if (points.length === 1) {
    const point = points[0]
    const y = point.y === null ? 'N/A' : point.y
    summary.textContent = `单点 ${point.t}: ${y}`
    marker.setAttribute('cx', '160')
    marker.setAttribute('cy', '60')
    ;(marker as SVGElement).style.display = ''
    polyline.setAttribute('points', '')
    return
  }
  const start = points[0].t
  const span = points[points.length - 1].t - start || 1
  let min = Infinity
  let max = -Infinity
  for (const point of valid) {
    if (point.y < min) min = point.y
    if (point.y > max) max = point.y
  }
  const range = max - min || 1
  const segments: string[] = []
  let segment: string[] = []
  for (const point of points) {
    if (point.y === null) {
      if (segment.length > 0) segments.push(segment.join(' '))
      segment = []
      continue
    }
    const x = ((point.t - start) / span) * 300 + 10
    const y = 110 - ((point.y - min) / range) * 90
    segment.push(`${round(x)},${round(y)}`)
  }
  if (segment.length > 0) segments.push(segment.join(' '))
  polyline.setAttribute('points', segments.join(' '))
  ;(marker as SVGElement).style.display = 'none'
  const latest = points[points.length - 1]
  summary.textContent = `最新 ${latest.t}: ${latest.y === null ? 'N/A' : latest.y}`
}

function round(value: number): number {
  return Math.round(value * 100) / 100
}

function normalizePoints(
  value: JsonValue | undefined,
): { ok: true; value: Point[] } | { ok: false; code: string; message: string } {
  if (value === undefined) return { ok: true, value: [] }
  if (!Array.isArray(value)) {
    return { ok: false, code: 'GENUI_POINTS', message: 'points 必须是数组' }
  }
  if (value.length > GENUI_LIMITS.maxChartPoints) {
    return {
      ok: false,
      code: 'GENUI_CHART_LIMIT',
      message: `points 超过上限 ${GENUI_LIMITS.maxChartPoints}`,
    }
  }
  const result: Point[] = []
  let last = -Infinity
  for (let index = 0; index < value.length; index += 1) {
    const item = value[index]
    if (!isRecord(item)) {
      return {
        ok: false,
        code: 'GENUI_POINTS',
        message: `points/${index} 必须是对象`,
      }
    }
    const t = item.t
    const y = item.y
    if (typeof t !== 'number' || !Number.isSafeInteger(t)) {
      return {
        ok: false,
        code: 'GENUI_POINTS',
        message: `points/${index}/t 必须是安全整数`,
      }
    }
    if (t <= last) {
      return {
        ok: false,
        code: 'GENUI_POINTS_ORDER',
        message: `points/${index}/t 必须严格递增`,
      }
    }
    if (y !== null && (typeof y !== 'number' || !Number.isFinite(y))) {
      return {
        ok: false,
        code: 'GENUI_POINTS',
        message: `points/${index}/y 必须是有限数值或 null`,
      }
    }
    last = t
    result.push({ t, y })
  }
  return { ok: true, value: result }
}

function isPath(
  value: JsonValue | undefined,
): value is Readonly<{ '@path': string }> {
  return (
    isRecord(value) &&
    Object.keys(value).length === 1 &&
    typeof value['@path'] === 'string'
  )
}

function bindingPointer(value: JsonValue | undefined): string | undefined {
  return isPath(value) ? value['@path'] : undefined
}

function stringValue(value: JsonValue | undefined): string {
  return typeof value === 'string' ? value : ''
}
