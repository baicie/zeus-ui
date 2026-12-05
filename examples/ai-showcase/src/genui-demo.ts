import type { JsonObject } from '@zeus-web/genui'
import { BASIC_CATALOG_ID, ZEUS_CATALOG_ID } from '@zeus-web/genui'

export const GENUI_CATALOG_SURFACE = 'catalog-example'

export const CATALOG_CREATE = {
  version: '1.0',
  createSurface: {
    surfaceId: GENUI_CATALOG_SURFACE,
    catalogId: BASIC_CATALOG_ID,
    components: [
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
        ],
      },
      {
        id: 'card',
        component: 'Card',
        child: 'mem',
      },
      {
        id: 'mem',
        component: 'Metric',
        '@catalogId': ZEUS_CATALOG_ID,
        label: '内存',
        value: { '@path': '/readings/memoryPercent' },
        unit: '%',
      },
      {
        id: 'note',
        component: 'TextField',
        label: '备注',
        value: { '@path': '/draft/note' },
      },
      {
        id: 'mirror',
        component: 'Text',
        text: { '@path': '/draft/note' },
      },
      {
        id: 'controls',
        component: 'Row',
        children: ['filter', 'submit'],
      },
      {
        id: 'filter',
        component: 'ChoicePicker',
        label: '范围',
        options: [
          { label: '全部', value: 'all' },
          { label: '告警', value: 'warn' },
        ],
        value: { '@path': '/draft/filters' },
      },
      {
        id: 'submit',
        component: 'Button',
        variant: 'primary',
        child: 'submit-label',
        action: {
          event: {
            name: 'apply_filter',
            context: {
              note: { '@path': '/draft/note' },
              filter: { '@path': '/draft/filters' },
            },
          },
        },
      },
      {
        id: 'submit-label',
        component: 'Text',
        text: '应用筛选',
      },
      {
        id: 'table',
        component: 'Table',
        '@catalogId': ZEUS_CATALOG_ID,
        columns: [
          { field: 'name', header: '进程' },
          { field: 'cpu', header: 'CPU %' },
        ],
        rows: { '@path': '/readings/processes' },
      },
      {
        id: 'trend',
        component: 'LineChart',
        '@catalogId': ZEUS_CATALOG_ID,
        label: '内存趋势',
        points: { '@path': '/readings/points' },
      },
      {
        id: 'logs',
        component: 'LogViewer',
        '@catalogId': ZEUS_CATALOG_ID,
        entries: { '@path': '/readings/logs' },
      },
      {
        id: 'guide',
        component: 'Markdown',
        '@catalogId': ZEUS_CATALOG_ID,
        text: '**本地示例**，点击应用后查看动作。',
      },
    ],
    dataModel: {
      draft: {
        note: '',
        filters: ['all'],
      },
      readings: {
        memoryPercent: 0,
        processes: [
          {
            id: 'p7',
            name: 'worker',
            cpu: 9,
          },
        ],
        points: [
          { t: 0, y: 0 },
          { t: 1000, y: null },
          { t: 2000, y: 3 },
        ],
        logs: [{ id: 'l1', text: '已连接', level: 'info' }],
      },
    },
  },
}

export const CATALOG_MESSAGES: readonly unknown[] = [
  {
    version: '1.0',
    updateDataModel: {
      surfaceId: GENUI_CATALOG_SURFACE,
      path: '/readings/memoryPercent',
      value: 64,
    },
  },
  {
    version: '1.0',
    updateComponents: {
      surfaceId: GENUI_CATALOG_SURFACE,
      components: [
        {
          id: 'controls',
          component: 'Row',
          children: ['submit', 'filter'],
        },
      ],
    },
  },
  {
    version: '1.0',
    updateDataModel: {
      surfaceId: GENUI_CATALOG_SURFACE,
      path: '/readings/logs',
      value: [
        { id: 'l1', text: '已连接', level: 'info' },
        { id: 'l2', text: '采集完成', level: 'info' },
      ],
    },
  },
]

export const FORWARD_REFERENCE = {
  version: '1.0',
  updateComponents: {
    surfaceId: GENUI_CATALOG_SURFACE,
    components: [
      {
        id: 'future',
        component: 'Row',
        children: [],
      },
      {
        id: 'guide',
        component: 'Markdown',
        '@catalogId': ZEUS_CATALOG_ID,
        text: '前向引用已补齐',
      },
    ],
  },
}

export const INVALID_CYCLE = {
  version: '1.0',
  updateComponents: {
    surfaceId: GENUI_CATALOG_SURFACE,
    components: [
      {
        id: 'submit',
        component: 'Button',
        variant: 'primary',
        child: 'submit-label',
        action: { event: { name: 'apply_filter', context: {} } },
      },
      {
        id: 'submit-label',
        component: 'Text',
        text: '循环',
      },
      {
        id: 'cycle-a',
        component: 'Row',
        children: ['cycle-b'],
      },
      {
        id: 'cycle-b',
        component: 'Row',
        children: ['cycle-a'],
      },
    ],
  },
}

export const UNKNOWN_COMPONENT = {
  version: '1.0',
  updateComponents: {
    surfaceId: GENUI_CATALOG_SURFACE,
    components: [
      {
        id: 'guide',
        component: 'UnregisteredControl',
        text: '未知',
      },
    ],
  },
}

export type GenUiHostMessage = Readonly<Record<string, unknown>>

export function nextCatalogDataMessage(): JsonObject {
  return {
    version: '1.0',
    updateDataModel: {
      surfaceId: GENUI_CATALOG_SURFACE,
      path: '/readings/memoryPercent',
      value: 64,
    },
  } as unknown as JsonObject
}
