// @vitest-environment jsdom

import type {
  DataGridCellActionDetail,
  DataGridCellRenderer,
  DataGridRowData,
} from '../../../packages/advanced/data-grid/src'

import { afterEach, describe, expect, it } from 'vitest'
import {
  cleanupDataGridFixtures,
  getCell,
  getViewport,
  keydown,
  mountDataGrid,
  nextFrame,
  setElementClientHeight,
  setElementClientWidth,
} from './data-grid-runtime-harness'

afterEach(() => {
  cleanupDataGridFixtures()
})

describe('data grid editing and identity', () => {
  it('commits an edited cell to its row key and keeps that target after virtual re-entry', async () => {
    interface Handle {
      container: HTMLElement
      input: HTMLInputElement
    }

    const renderer: DataGridCellRenderer<
      DataGridRowData,
      unknown,
      Handle,
      HTMLElement
    > = {
      mount(container, input) {
        const field = document.createElement('input')
        field.value = String(input.value ?? '')
        field.dataset.editorFor = `${String(input.rowKey)}:${input.columnId}`
        container.append(field)
        return { container, input: field }
      },
      update(handle, input) {
        handle.input.dataset.editorFor = `${String(input.rowKey)}:${input.columnId}`
        if (document.activeElement !== handle.input) {
          handle.input.value = String(input.value ?? '')
        }
      },
      dispose(handle) {
        handle.container.replaceChildren()
      },
    }
    const rows: DataGridRowData[] = Array.from({ length: 100 }, (_, index) => ({
      id: `row-${index}`,
      name: `Name ${index}`,
    }))
    const grid = await mountDataGrid({
      rows,
      columns: [
        {
          id: 'name',
          header: 'Name',
          field: 'name',
          cellRenderer: renderer,
        },
      ],
      virtual: true,
      rowHeight: 40,
      overscan: 1,
      overscanColumns: 0,
    })
    const viewport = getViewport(grid)
    setElementClientHeight(viewport, 80)
    setElementClientWidth(viewport, 160)
    grid.refreshViewport()
    await nextFrame()

    const commits: Array<{ rowKey: string; columnId: string; value: string }> =
      []
    grid.addEventListener('cell-action', event => {
      const detail = (event as CustomEvent<DataGridCellActionDetail>).detail
      if (
        detail.action !== 'keydown' ||
        (detail.nativeEvent as KeyboardEvent).key !== 'Enter'
      ) {
        return
      }
      const editor = detail.nativeEvent.target as HTMLInputElement
      commits.push({
        rowKey: String(detail.cell.row.key),
        columnId: detail.cell.column.id,
        value: editor.value,
      })
    })

    const editorFor = (rowKey: string): HTMLInputElement =>
      getCell(grid, rowKey, 'name').querySelector<HTMLInputElement>(
        'input[data-editor-for]',
      )!
    const firstEditor = editorFor('row-0')
    expect(firstEditor.dataset.editorFor).toBe('row-0:name')
    firstEditor.focus()
    firstEditor.value = 'Ada edited'
    firstEditor.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
      }),
    )
    await nextFrame()
    expect(commits).toEqual([
      { rowKey: 'row-0', columnId: 'name', value: 'Ada edited' },
    ])

    grid.scrollToOffset(2_000)
    await nextFrame()
    expect(
      grid.querySelector('[data-slot="data-grid-cell"][data-row-key="row-0"]'),
    ).toBeNull()

    grid.scrollToOffset(0)
    await nextFrame()
    const returned = editorFor('row-0')
    expect(returned).not.toBe(firstEditor)
    expect(returned.dataset.editorFor).toBe('row-0:name')
    returned.focus()
    returned.value = 'Ada again'
    returned.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
      }),
    )
    await nextFrame()
    expect(commits).toHaveLength(2)
    expect(commits[1]).toEqual({
      rowKey: 'row-0',
      columnId: 'name',
      value: 'Ada again',
    })
    expect(commits.every(commit => commit.rowKey === 'row-0')).toBe(true)
  })

  it('keeps keyboard navigation, active cell identity and Enter commit target aligned', async () => {
    const rows: DataGridRowData[] = Array.from({ length: 30 }, (_, index) => ({
      id: `row-${index}`,
      name: `Name ${index}`,
      age: index,
    }))
    const grid = await mountDataGrid({
      rows,
      columns: [
        { id: 'name', header: 'Name', field: 'name', width: 120 },
        { id: 'age', header: 'Age', field: 'age', width: 80 },
      ],
      virtual: true,
      rowHeight: 40,
      overscan: 0,
      overscanColumns: 0,
    })
    const viewport = getViewport(grid)
    setElementClientHeight(viewport, 120)
    setElementClientWidth(viewport, 300)
    grid.refreshViewport()
    await nextFrame()

    const commits: Array<{ rowKey: string; columnId: string }> = []
    grid.addEventListener('cell-action', event => {
      const detail = (event as CustomEvent<DataGridCellActionDetail>).detail
      if (
        detail.action === 'keydown' &&
        (detail.nativeEvent as KeyboardEvent).key === 'Enter'
      ) {
        commits.push({
          rowKey: String(detail.cell.row.key),
          columnId: detail.cell.column.id,
        })
      }
    })
    const activeCell = (): HTMLElement =>
      grid.querySelector<HTMLElement>(
        '[data-slot="data-grid-cell"][data-active]',
      )!
    const expectActive = (rowKey: string, columnId: string): HTMLElement => {
      expect(grid.getActiveCell()).toMatchObject({ rowKey, columnId })
      const cell = activeCell()
      expect(cell.getAttribute('data-row-key')).toBe(rowKey)
      expect(cell.getAttribute('data-column-id')).toBe(columnId)
      expect(document.activeElement).toBe(cell)
      expect(viewport.getAttribute('aria-activedescendant')).toBe(cell.id)
      return cell
    }

    const start = getCell(grid, 'row-0', 'name')
    start.focus()
    keydown(start, 'ArrowRight')
    await nextFrame()
    expectActive('row-0', 'age')

    keydown(getCell(grid, 'row-0', 'age'), 'ArrowDown')
    await nextFrame()
    const firstTarget = expectActive('row-1', 'age')
    keydown(firstTarget, 'Enter')
    await nextFrame()
    expect(commits).toEqual([{ rowKey: 'row-1', columnId: 'age' }])
    expect(grid.getActiveCell()).toMatchObject({
      rowKey: 'row-1',
      columnId: 'age',
    })

    keydown(firstTarget, 'ArrowLeft')
    await nextFrame()
    const secondTarget = expectActive('row-1', 'name')
    keydown(secondTarget, 'Enter')
    await nextFrame()
    expect(commits).toEqual([
      { rowKey: 'row-1', columnId: 'age' },
      { rowKey: 'row-1', columnId: 'name' },
    ])
  })
})
