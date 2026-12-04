# GenUI 组件目录与浏览器验收契约

ds41-f 先把第 3 节的消息放进 `#/genui`，用同一页面验收十二种能力。第 4 节的 JSON 是五个 Zeus 扩展组件的目录草案，可以直接复制为实现时的 catalog 输入。运行时状态、API 和 Terminal 的真实资源卡见 [MVP 实施设计](./genui-mvp-ds41f-implementation.md)。

## 1. 如何选择工厂与校验器

1. **先确定所属目录。** 优先使用节点的 `@catalogId`，再用 Surface 的 `catalogId`。本例显式指定默认 Basic。目录字段的拼写、大小写、协议版本和值都按原值匹配。默认目录即使是 Basic，扩展节点仍可逐个覆盖。`catalogId` 是离线查表键。
2. **再检查定义，再检查绑定值。** 官方 `agent_to_renderer.json` 的 `Component` 通过相对引用 `catalog.json#/$defs/anyComponent` 连接目录。这个引用不能直接用 Basic-only validator 处理混合目录。实现一个 `resolveCatalog(catalogId)`，把 Surface 默认目录和节点 `@catalogId` 路由到内存中的 Basic 或 Zeus schema，再组合校验 `ComponentCommon`、选中目录定义和 `unevaluatedProperties:false`。外层 envelope 仍按官方 schema 校验。对扩展 `rows` 等字段，wire JSON 验的是指针形状，另在读到数据时校验解析后的数组。收到了新目录 ID、未协商的功能或未知组件时进入错误处理，流程见第 5 节。[官方消息 schema](https://github.com/a2ui-project/a2ui/blob/07cedd297cea06a0c0a6ce29469e222b893884c9/specification/v1_0/json/agent_to_renderer.json) · [官方公共类型](https://github.com/a2ui-project/a2ui/blob/07cedd297cea06a0c0a6ce29469e222b893884c9/specification/v1_0/json/common_types.json)
3. **渲染由内置工厂完成。** 工厂可以取得容器、已验证的定义、受管路径读写和动作分派函数。目录里的字段不能变成任意 DOM 标签名、WC property、事件处理器、CSS 字符串或模块地址。注册 WC 时调用目标包 `/wc` 入口的 `defineCustomElement` 或 `defineCustomElements`，在浏览器端按需注册一次。
4. **实例以 Surface 内的 ID 区分。** 每条定义具有非空 ID 和 `component`。数据更新沿绑定写入一个现有控件，结构更新再按 ID 处理位置、类型与工厂。`child` 与 `children` 引用其他组件的 ID。`Card`、`Button` 只有一个子引用，`Row`、`Column` 为有序多子项，其余叶组件不接受布局子项。前向引用先留位置，目标定义到达后再验证父子关系。
5. **字段约定。** 下文 `S` 表示字符串或单键对象 `{"@path":"/绝对/路径"}`，`P<T>` 表示同样的单键绑定，取到值后须符合 `T`。普通字符串永远作字面值，包括以斜杠开头的字符串。`~1` 表示键内的斜杠，`~0` 表示键内的波浪号。指针按分段解码。首版不接受相对路径、`@call` 或任意 JS 表达式。
6. **输出无障碍名称。** `TextField.label`、`ChoicePicker.label`、`Metric.label`、`LineChart.label` 显示为可读文本，`zw-input` 的实际输入框和 `zw-select` 的实际 combobox 都需可通过 role 和名称定位。支持可选公共 `@accessibility: { label: S }` 来指定辅助名称，两者同在时辅助名称优先。`ChoicePicker` 的 label 是官方可选字段。无 label 或辅助名称时，使用宿主本地化“选择项目”。字段以本表声明的首版子集为准，可选的 `@checks`、`@metadata` 扩展、样式提示等未经协商时返回可定位诊断。接入新字段时同时补充定义、WC 映射和一次可见断言。

下面是绑定官方相对引用所用的本地 schema 形状。为每个已知的 Surface 默认目录预编译一份校验器。`catalogs` 只包含本包提供的 Basic 与 Zeus 目录 JSON，二者的 canonical ID 和 Basic 目录相对路径下的 `common_types.json` 都登记到同一个离线 registry。

```js
function bindCatalogSchema(surfaceDefault, catalogs) {
  return {
    $id: 'https://a2ui.org/specification/v1_0/catalog.json',
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $defs: {
      anyComponent: {
        oneOf: catalogs.map(({ catalogId }) => ({
          type: 'object',
          required: catalogId === surfaceDefault ? [] : ['@catalogId'],
          properties: { '@catalogId': { const: catalogId } },
          allOf: [{ $ref: catalogId + '#/$defs/anyComponent' }],
        })),
      },
    },
  }
}
```

该 validator 用于已经识别的工厂。第一次收到类型未知的节点时，先校验 envelope 和公共字段，再按第 5 节写入不可交互的占位。不要通过放宽所有节点的属性校验来兼容扩展目录。

## 2. 每个组件需要实现什么

### 官方 Basic 的七项

使用固定快照的 Basic Catalog。下列默认值用于省略相应字段的定义。未列入的合法上游能力可在后续扩展支持。[Basic Catalog](https://github.com/a2ui-project/a2ui/blob/07cedd297cea06a0c0a6ce29469e222b893884c9/catalogs/basic/v1/catalog.json)

| 组件                   | 接受的字段与默认值                                                                                                                                                                                                                                    | DOM、事件和可见断言                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Text                   | `text:S` 必填。`variant` 为 `body`（默认）或 `caption`                                                                                                                                                                                                | 普通文本写入同一个 Text 节点。实现轻量格式时限于行内 strong、emphasis、code 与换行，可复用 Markdown AST，链接展开为可见文字、图片只呈现替代文字。字符串从 A 改为 B 后，同位置元素和相邻输入保持身份                                                                                                                                                                    |
| Row                    | `children:string[]` 必填，可为空。`justify` 默认 `start`，接受 `start/end/center/spaceBetween/spaceAround/spaceEvenly/stretch`。`align` 默认 `stretch`，接受 `start/end/center/stretch`                                                               | 既有子节点在 flex 主轴横排。枚举映射到固定 CSS 值，例如 `spaceBetween → space-between`。用同一父组件把两个 child 交换顺序，可再次取到原来的 DOM 节点                                                                                                                                                                                                                   |
| Column                 | 字段与 Row 相同                                                                                                                                                                                                                                       | flex 主轴纵排。`root` 先列出未到达的 child 时其他可用子项照常显示，补发定义后该 child 出现在原定位置                                                                                                                                                                                                                                                                   |
| Card                   | `child:string` 必填                                                                                                                                                                                                                                   | `zw-card` 默认插槽承载一个稳定 child。需要多项内容时在 child 处引用 Column。一次 Metric 或表格内容更新保持外部卡片和插槽容器身份。[Card](../../packages/primitives/card/src/card.tsx)                                                                                                                                                                                  |
| Button                 | `child:string`、`action.event.name:string` 必填。首版 child 指向文字标签。`variant` 为 `default/primary/borderless`，默认 `default`。`event.context` 可省略，默认为空对象，各值为 JSON 原语（字符串、数字、布尔）、原样数据数组或对象，或单键 `@path` | `variant` 分别映射 `zw-button` 的 `default/primary/ghost`。只监听 `press`，键盘 Enter、Space 与鼠标各触发一次。点击时重新读取当时的绑定值，复制为独立的出站 context。字段解引用失败、按钮已卸载或源失效时不调用宿主。`action.event.userMessage`、`action.functionCall` 在首版能力以外。[Button](../../packages/primitives/button/src/button.tsx)                       |
| TextField（Input）     | `label:S` 和 `value:S` 必填，可选 `placeholder:S`。`variant` 省略或 `shortText`                                                                                                                                                                       | 监听 `zw-input` 的 `value-change.detail.value`，同步更新写入目标。字面 `value` 初始化本地草稿，相同定义重发、更新 label 或无关指标时沿用草稿，收到不同的字面 value 或切换 binding 时按新定义重置。程序设置 `.value` 前比较 live 值。焦点、选区和输入法检查见下。[Input](../../packages/primitives/input/src/input.tsx)                                                 |
| ChoicePicker（Select） | `options:[{label:S,value:string}]` 和 `value:string[] 或 P<string[]>` 必填。`variant` 默认且仅支持 `mutuallyExclusive`。实际值为 `[]` 或 `[v]`，v 必须在已知选项中，选项值唯一。`label:S` 可选，首版只支持默认单选交互                                | option 投到 `zw-select`，只在定义或其 label 变化时更新必要的 option。WC 的单选 property 和事件是标量，adapter 显式双向转换。可给每个 option 使用 `v:` 加原值的内部 token，保留空 token 表示无选项，因此 `[]` 与 `[""]` 可区分。用户选“告警”时 model 获得 `["warn"]`。原有 combobox 在无关指标更新时保持打开。[Select](../../packages/primitives/select/src/select.tsx) |

在 Input 中，既有实现会在 `value-change` 回调结束时再读一次受控 value。因此本地回写必须发生在同一个事件栈内。输入法组合期间，adapter 接受用户原始输入并保持控件 live 值，延后同路径外部值对控件的写入。以 `compositionend` 提交的本地最终值收束冲突，后续到达的新消息正常生效。要同时验证普通拼写和一次真实中文输入。仅字面值的控件通过实例保存草稿，不同 ID 绑定同一路径时通过 Data Model 共享编辑结果。程序刷新不派发用户动作。

ChoicePicker 的 option 保留 wire 值，token 仅存在于 WC 边界。若某次完整组件定义替换同时删除现有选项，原选项不得继续显示为有效。把失配作为可定位的绑定错误，等待数据模型提供新值。展示“未选择”时不得悄悄把第一项写进 Data Model。`zw-select` 的内部 `syncOptions` 能重建 listbox 选项，无关 patch 不得重设 `.value` 或重投 option。[Select 的选项同步](../../packages/primitives/select/src/select.tsx)

### Zeus 扩展的五项

目录 ID 固定为 `https://github.com/baicie/zeus-ui/catalogs/genui/v1`。数值为有限 JSON number。以下五项均为叶组件，第 4 节规定 wire schema，下面的约束在绑定解析后执行。

| 组件      | 输入与更新                                                                                                                                                                                                                                                                                                                                                                                     | 可见验收                                                                                                                                                                                                                                                                                  |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Markdown  | `text:S` 必填。复用 `parseMarkdown → markdownView` 和局部 `patchChildren`。链接经 `sanitizeHref`，外链沿用现有 rel 规则，远程图片沿用默认不加载。流式字符串整段替换时只 patch 这一个叶                                                                                                                                                                                                         | 粗体有语义标签，原始 HTML 以文本显示，危险协议不产生可点击链接。未闭合的代码围栏先可读，后续片段闭合后其相邻输入仍有焦点。[安全解析](../../packages/ai-primitives/src/markdown.ts) · [视图](../../packages/ai-primitives/src/views.ts) · [DOM 更新](../../packages/ai-wc/src/patch.ts)    |
| Table     | `columns` 为非空 `[{field:string,header:string}]`，两字段均必填且非空，`field` 不能重复。`rows:P<Row[]>` 必填。每行有唯一 `id`（非空字符串或有限数字），显示列从行的自有字段取值，接受字符串、数值、布尔或 null。未提供值或 null 显示缺失标识。WC 列映射为 `{id:field,field,header}`。键在 Grid 中会转字符串，因此 `7` 与 `"7"` 冲突。数据变化经 `.rows` property，列定义变化才更新 `.columns` | 仅把 worker 的 cpu 由 9 调为 11，表头、Grid 宿主、选中行逻辑 ID 保留。换行顺序后选中状态仍在原 ID。空行数组显示空态，重复或缺失行键须在调用 Grid 前发现。[列类型](../../packages/advanced/data-grid/src/types.ts) · [行键与取值](../../packages/advanced/data-grid/src/core/row-model.ts) |
| Metric    | `label:S`、`value:number 或 null 或 P<number\|null>` 必填，`unit:S` 可省略。以本地节点显示标签、数值与单位。百分号紧随数值，其他单位间留空格。`null`、未到达或已删除路径显示 `N/A`，保留 label 且不附单位                                                                                                                                                                                      | 依次出现 `0% → 64% → N/A`。每次只改当前输出值，三次都是同一个指标外壳。宿主负责计量单位换算                                                                                                                                                                                               |
| LineChart | `label:S`、`points:P<Point[]>` 必填。`Point={t,y}`，t 为 epoch 毫秒的安全整数，y 为有限数值或 null，t 严格递增。一条有序序列，空值处分段，空、单点、恒值需单独处理以避开除零。单点画 marker，连续有效点交给原生 SVG polyline。附可读时间范围和最新观测值                                                                                                                                       | 示例两侧各一个点，中间无连线，追加同时间戳应诊断索引，时刻最新但 y 为 null 时注明该观测缺失。空序列显示“暂无数据”。程序不制造采样点                                                                                                                                                       |
| LogViewer | `entries:P<Entry[]>` 必填。每条 `{id:string,text:string,level?}`，id 非空且唯一，level 可为 `debug/info/warn/error`，默认 `info`。宿主传当前窗口，按 id 追加、修订、删除或重排已有行。将日志写为纯文本。窗口滑动时优先以仍存在的首个可见行 ID 及像素偏移保住阅读位置                                                                                                                           | 位于末尾时追加后跟随，滚动到上方时相同追加保持当前阅读行。重复同一快照后行数不变，修订 l1 只改变该行文本，空数组可清空整个窗口                                                                                                                                                            |

输入来源未准备好时，S 可暂时显示空文字，集合控件显示等待，Metric 显示 `N/A`。错误类型与合法空值有不同的诊断。绑定合法且屏幕上已有值时，按主设计保留可用视图，直到收到可解释的新值。

## 3. 一份覆盖全部组件的消息与动作

此处数组包含四条按序输入。它是 showcase 演示数据。一次 apply 调用只接收其中一条。第一条创建 13 个实例，含 12 种组件（Text 有两处）。内存初值 0%，网格显示 worker，日志只有 l1。对同一页面执行三次人工动作时，依次输入“值班”、选择“告警”、点击“应用筛选”。对镜像 Text 和出站 context 的观测须使用实时模型值。

```json
[
  {
    "version": "1.0",
    "createSurface": {
      "surfaceId": "catalog-example",
      "catalogId": "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
      "components": [
        {
          "id": "root",
          "component": "Column",
          "children": [
            "card",
            "note",
            "mirror",
            "controls",
            "table",
            "trend",
            "logs",
            "guide"
          ]
        },
        {
          "id": "card",
          "component": "Card",
          "child": "mem"
        },
        {
          "id": "mem",
          "component": "Metric",
          "@catalogId": "https://github.com/baicie/zeus-ui/catalogs/genui/v1",
          "label": "内存",
          "value": {
            "@path": "/readings/memoryPercent"
          },
          "unit": "%"
        },
        {
          "id": "note",
          "component": "TextField",
          "label": "备注",
          "value": {
            "@path": "/draft/note"
          }
        },
        {
          "id": "mirror",
          "component": "Text",
          "text": {
            "@path": "/draft/note"
          }
        },
        {
          "id": "controls",
          "component": "Row",
          "children": ["filter", "submit"]
        },
        {
          "id": "filter",
          "component": "ChoicePicker",
          "label": "范围",
          "options": [
            {
              "label": "全部",
              "value": "all"
            },
            {
              "label": "告警",
              "value": "warn"
            }
          ],
          "value": {
            "@path": "/draft/filter"
          }
        },
        {
          "id": "submit",
          "component": "Button",
          "variant": "primary",
          "child": "submit-label",
          "action": {
            "event": {
              "name": "apply_filter",
              "context": {
                "note": {
                  "@path": "/draft/note"
                },
                "filter": {
                  "@path": "/draft/filter"
                }
              }
            }
          }
        },
        {
          "id": "submit-label",
          "component": "Text",
          "text": "应用筛选"
        },
        {
          "id": "table",
          "component": "Table",
          "@catalogId": "https://github.com/baicie/zeus-ui/catalogs/genui/v1",
          "columns": [
            {
              "field": "name",
              "header": "进程"
            },
            {
              "field": "cpu",
              "header": "CPU %"
            }
          ],
          "rows": {
            "@path": "/readings/processes"
          }
        },
        {
          "id": "trend",
          "component": "LineChart",
          "@catalogId": "https://github.com/baicie/zeus-ui/catalogs/genui/v1",
          "label": "内存趋势",
          "points": {
            "@path": "/readings/points"
          }
        },
        {
          "id": "logs",
          "component": "LogViewer",
          "@catalogId": "https://github.com/baicie/zeus-ui/catalogs/genui/v1",
          "entries": {
            "@path": "/readings/logs"
          }
        },
        {
          "id": "guide",
          "component": "Markdown",
          "@catalogId": "https://github.com/baicie/zeus-ui/catalogs/genui/v1",
          "text": "**本地示例**，点击应用后查看动作。"
        }
      ],
      "dataModel": {
        "draft": {
          "note": "",
          "filter": ["all"]
        },
        "readings": {
          "memoryPercent": 0,
          "processes": [
            {
              "id": "p7",
              "name": "worker",
              "cpu": 9
            }
          ],
          "points": [
            {
              "t": 0,
              "y": 0
            },
            {
              "t": 1000,
              "y": null
            },
            {
              "t": 2000,
              "y": 3
            }
          ],
          "logs": [
            {
              "id": "l1",
              "text": "已连接",
              "level": "info"
            }
          ]
        }
      }
    }
  },
  {
    "version": "1.0",
    "updateDataModel": {
      "surfaceId": "catalog-example",
      "path": "/readings/memoryPercent",
      "value": 64
    }
  },
  {
    "version": "1.0",
    "updateComponents": {
      "surfaceId": "catalog-example",
      "components": [
        {
          "id": "controls",
          "component": "Row",
          "children": ["submit", "filter"]
        }
      ]
    }
  },
  {
    "version": "1.0",
    "updateDataModel": {
      "surfaceId": "catalog-example",
      "path": "/readings/logs",
      "value": [
        {
          "id": "l1",
          "text": "已连接",
          "level": "info"
        },
        {
          "id": "l2",
          "text": "采集完成",
          "level": "info"
        }
      ]
    }
  }
]
```

在固定时钟下，点击一次的期望输出如下。在真实应用中以实际点击时间为准。本示例的 `apply_filter` 只用于浏览器页面。Terminal 的真实资源按钮使用主设计约定的 `refresh_inspector` 与空 context。

```json
{
  "version": "1.0",
  "action": {
    "name": "apply_filter",
    "surfaceId": "catalog-example",
    "sourceComponentId": "submit",
    "timestamp": "2026-12-04T00:00:00Z",
    "context": {
      "note": "值班",
      "filter": ["warn"]
    }
  }
}
```

分别重放以观察数据、结构和事件。

- 聚焦输入框、将选区放在“值班”中间，再直接送第 2 条消息。应看到 `64%`，原来的 `input` 节点、`activeElement`、选区和镜像文本保持原样。另打开选择器，重做相同的指标补丁，继续用方向键选项。
- 第 3 条只重排 `controls` 内的按钮与选择器。比较两个 WC 更新前后的 DOM 引用，按钮只挂一个事件监听器，再按一次 Enter 只增加一条动作。
- 第 4 条给绑定的日志数组换了引用。应显示 l1、l2，旧 l1 节点沿用。再次重放第 4 条，仍是两条日志。页面销毁后重复触发旧 DOM 事件，宿主的动作数不应增长。

## 4. 可复制的扩展目录

数据模型的 row、point、entry 内容受第 2 节的运行时契约约束，schema 描述的是发给 renderer 的组件定义。`functions` 为空，`anyFunction:false`。这里是一个完整 JSON 文档，可用固定的官方 catalog-definition schema 检查。[目录结构 schema](https://github.com/a2ui-project/a2ui/blob/07cedd297cea06a0c0a6ce29469e222b893884c9/specification/v1_0/json/catalog_definition.json)

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://github.com/baicie/zeus-ui/catalogs/genui/v1",
  "catalogId": "https://github.com/baicie/zeus-ui/catalogs/genui/v1",
  "protocolVersion": "1.0",
  "title": "Zeus GenUI v1",
  "components": {
    "Markdown": {
      "type": "object",
      "properties": {
        "component": {
          "const": "Markdown"
        },
        "text": {
          "$ref": "#/$defs/TextValue"
        }
      },
      "required": ["component", "text"]
    },
    "Table": {
      "type": "object",
      "properties": {
        "component": {
          "const": "Table"
        },
        "columns": {
          "type": "array",
          "minItems": 1,
          "items": {
            "type": "object",
            "properties": {
              "field": {
                "type": "string",
                "minLength": 1
              },
              "header": {
                "type": "string",
                "minLength": 1
              }
            },
            "required": ["field", "header"],
            "additionalProperties": false
          }
        },
        "rows": {
          "$ref": "#/$defs/AbsoluteBinding"
        }
      },
      "required": ["component", "columns", "rows"]
    },
    "Metric": {
      "type": "object",
      "properties": {
        "component": {
          "const": "Metric"
        },
        "label": {
          "$ref": "#/$defs/TextValue"
        },
        "value": {
          "oneOf": [
            {
              "type": ["number", "null"]
            },
            {
              "$ref": "#/$defs/AbsoluteBinding"
            }
          ]
        },
        "unit": {
          "$ref": "#/$defs/TextValue"
        }
      },
      "required": ["component", "label", "value"]
    },
    "LineChart": {
      "type": "object",
      "properties": {
        "component": {
          "const": "LineChart"
        },
        "label": {
          "$ref": "#/$defs/TextValue"
        },
        "points": {
          "$ref": "#/$defs/AbsoluteBinding"
        }
      },
      "required": ["component", "label", "points"]
    },
    "LogViewer": {
      "type": "object",
      "properties": {
        "component": {
          "const": "LogViewer"
        },
        "entries": {
          "$ref": "#/$defs/AbsoluteBinding"
        }
      },
      "required": ["component", "entries"]
    }
  },
  "functions": {},
  "$defs": {
    "anyComponent": {
      "oneOf": [
        {
          "$ref": "#/components/Markdown"
        },
        {
          "$ref": "#/components/Table"
        },
        {
          "$ref": "#/components/Metric"
        },
        {
          "$ref": "#/components/LineChart"
        },
        {
          "$ref": "#/components/LogViewer"
        }
      ]
    },
    "anyFunction": false,
    "AbsoluteBinding": {
      "type": "object",
      "properties": {
        "@path": {
          "type": "string",
          "pattern": "^(?:/(?:[^~/]|~[01])*)+$"
        }
      },
      "required": ["@path"],
      "additionalProperties": false
    },
    "TextValue": {
      "oneOf": [
        {
          "type": "string"
        },
        {
          "$ref": "#/$defs/AbsoluteBinding"
        }
      ]
    }
  }
}
```

## 5. 如何报告错误

本地通过 `onDiagnostic` 暴露 `code`、`message` 和已知的 `surfaceId`、`componentId`、`path`。输入错误用入站 envelope 内的 JSON Pointer，例如 `/createSurface/components/2/value/@path`。已解析数据错误用数据模型内路径，例如 `/readings/points/1/y`。将这两种路径连同来源记录，避免把 model 错误误指向定义。相同输入重复到达只须保留一次相同的持续诊断。完整定义、绑定值或子引用修复后撤销对应诊断。

| 失败位置                                         | Result 与可见状态                                                                                                                                                 |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| envelope、受管字段或父子图校验失败               | 整条拒绝，先前可用的定义、字段绑定与 DOM 保持原状。包括已知类型字段不合法、同一批内重复 ID、双 parent、环以及用不受支持的定义替换原来有效的节点                   |
| 首次遇到未知工厂                                 | 仅当 envelope 合法、目录可识别且该 ID 首次出现时，允许提交只读占位并报告诊断。其他合法节点照常显示，占位仅保留 ID 和错误信息。未知 Surface 目录在创建阶段直接拒绝 |
| 可解析的前向引用和等待数据                       | 消息正常提交，等待期间保留引用位置或字段订阅。后续合法定义或数据送达后局部挂载                                                                                    |
| 数据到达后字段类型、行键、时间序列或日志条目错误 | Data Model 消息本身按协议提交，字段工厂保留最后有效显示并明确标错，此前没有有效显示便呈现局部故障占位。下一条合法数据解除诊断，其他绑定持续更新                   |
| 点击时无法解析上下文                             | 该点击只通知宿主本地诊断，事件不会进入 `onAction`。卸载后不再接受该来源的点击                                                                                     |

若宿主需要回传错误，只发送官方 renderer-to-agent 形状。例如绑定形状错误采用 `VALIDATION_FAILED`，具备 `surfaceId`、`path` 和 `message`。禁止的父子组合可用 `UNALLOWED_CHILD` 或 `UNALLOWED_PARENT`。重复创建或图完整性问题按 `INTEGRITY_ERROR`，其他本地细目保持在 Diagnostic 中。工程中的具体本地原因、整条拒绝与局部显示行为以 [控制器实施交接](./genui-implementation-handoff.md) 的统一约定为准。[官方错误事件](https://github.com/a2ui-project/a2ui/blob/07cedd297cea06a0c0a6ce29469e222b893884c9/specification/v1_0/json/renderer_to_agent.json)

## 6. 最小负例与定位

在第 3 节的工作样例上，每次只改表中的一项。`path` 一律指向实际出错字段，附上已知的 surfaceId 与 componentId。下表的“原因”是人可读信息，结构性错误和 controller 的统一诊断码按主设计处理。前向引用等待数据或子定义时无需报错。

| 注入的单个变化                                                                            | 应观测到的结果                                                                                                                  |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| 删掉 `mem.@catalogId`                                                                     | 当前 Surface 默认 Basic，不能据名称把 Metric 猜成 Zeus 工厂。首次未知组件显示占位，其他合法节点照常，后续补正确完整定义即可恢复 |
| 把 `note.value` 写成 `{"path":"/draft/note"}` 或 `{"@path":"relative"}`                   | 拒绝新定义，在 `…/value` 或 `…/value/@path` 提示绑定形状或绝对指针错误。保留已有输入和草稿                                      |
| 把 `filter.value` 改成字符串 `"warn"`，或给目标路径两个选中值                             | 指出 ChoicePicker 的字符串数组或单选基数错误。不得静默取第一个值，也不得触发宿主动作                                            |
| 给 `controls` 的 child 列表添加同一个 ID 两次                                             | 指出重复引用，原来的顺序和实例仍可用。提供合法的完整 children 列表后恢复                                                        |
| 将已有 `table.columns[1].field` 改为与首列相同，或把 `processes` 改为含同一行键的两个对象 | 列或数据错误定位到第二个字段或重复行。Grid 收到的数据必须通过预检，避免内部抛错导致整个 Surface 中断                            |
| 将图表的 y 改成 `"3"`，或移除已到达日志项的 `id`                                          | 诊断路径定位到该序列元素，保留之前可读视图。补发正确数据后同一个图表或日志容器恢复                                              |
| 将 `submit` 的 `context.filter` 指到尚不存在的数据，再点击                                | 该点击只产生未解析动作参数的本地诊断，宿主收不到半个 action。补数据后一次点击只发一次动作                                       |

**设计验证记录。** 从本文提取三个 JSON 代码块，按第 1 节的方法绑定离线目录后，四条完整入站消息和一条出站动作均通过固定上游 JSON Schema，完整扩展目录通过官方 catalog-definition schema。另核对 13 个唯一 ID 全部从 root 可达、12 种组件均被使用，7 个字段或目录错配的反例均按预期失败。DOM 身份、IME 与跨 WebView 的可见断言待实现后验证。
