const fs = require('node:fs')
const path = require('node:path')

const repoRoot = path.resolve(__dirname, '..')
const Ajv2020 = require(
  path.join(repoRoot, 'packages/genui/node_modules/ajv/dist/2020.js'),
).default
const standalone = require(
  path.join(
    repoRoot,
    'packages/genui/node_modules/ajv/dist/standalone/index.js',
  ),
).default

const schemaRoot = path.join(repoRoot, 'packages/genui/schema')
const generatedRoot = path.join(repoRoot, 'packages/genui/src/schema/generated')
function read(name) {
  return stripDocumentation(
    JSON.parse(fs.readFileSync(path.join(schemaRoot, name), 'utf8')),
  )
}
const common = read('common_types.json')
const basic = read('basic-catalog.json')
const agent = read('agent_to_renderer.json')

/** The Zeus MVP subset: only these Basic components and no catalog functions. */
const SUPPORTED_BASIC = [
  'Text',
  'Row',
  'Column',
  'Card',
  'Button',
  'TextField',
  'ChoicePicker',
]

const basicSupported = JSON.parse(JSON.stringify(basic))
basicSupported.components = Object.fromEntries(
  SUPPORTED_BASIC.map(name => [name, basic.components[name]]),
)
basicSupported.functions = {}
basicSupported.$defs = {
  ...(basicSupported.$defs || {}),
  anyComponent: {
    oneOf: SUPPORTED_BASIC.map(name => ({ $ref: `#/components/${name}` })),
  },
  anyFunction: false,
}

/**
 * The pinned JSON stays byte-for-byte upstream. The compiled validator needs
 * the constraints, not the prose: dropping annotations before Ajv sees a schema
 * removes tens of kilobytes without changing any accept/reject decision.
 */
function stripDocumentation(value) {
  if (Array.isArray(value)) return value.map(stripDocumentation)
  if (!value || typeof value !== 'object') return value
  const result = {}
  for (const [key, child] of Object.entries(value)) {
    if (key === 'title' || key === 'description' || key === 'instructions') {
      continue
    }
    result[key] = stripDocumentation(child)
  }
  return result
}

const ZEUS_CATALOG_ID = 'https://github.com/baicie/zeus-ui/catalogs/genui/v1'

function absoluteBinding() {
  return {
    type: 'object',
    properties: {
      '@path': { type: 'string', pattern: '^(?:/(?:[^~/]|~[01])*)+$' },
    },
    required: ['@path'],
    additionalProperties: false,
  }
}

function textValue() {
  return { oneOf: [{ type: 'string' }, absoluteBinding()] }
}

const zeus = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: ZEUS_CATALOG_ID,
  catalogId: ZEUS_CATALOG_ID,
  protocolVersion: '1.0',
  title: 'Zeus GenUI v1',
  components: {
    Markdown: {
      type: 'object',
      properties: {
        component: { const: 'Markdown' },
        text: { $ref: '#/$defs/TextValue' },
      },
      required: ['component', 'text'],
    },
    Table: {
      type: 'object',
      properties: {
        component: { const: 'Table' },
        columns: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            properties: {
              field: { type: 'string', minLength: 1 },
              header: { type: 'string', minLength: 1 },
            },
            required: ['field', 'header'],
            additionalProperties: false,
          },
        },
        rows: { $ref: '#/$defs/AbsoluteBinding' },
      },
      required: ['component', 'columns', 'rows'],
    },
    Metric: {
      type: 'object',
      properties: {
        component: { const: 'Metric' },
        label: { $ref: '#/$defs/TextValue' },
        value: {
          oneOf: [
            { type: ['number', 'null'] },
            { $ref: '#/$defs/AbsoluteBinding' },
          ],
        },
        unit: { $ref: '#/$defs/TextValue' },
      },
      required: ['component', 'label', 'value'],
    },
    LineChart: {
      type: 'object',
      properties: {
        component: { const: 'LineChart' },
        label: { $ref: '#/$defs/TextValue' },
        points: { $ref: '#/$defs/AbsoluteBinding' },
      },
      required: ['component', 'label', 'points'],
    },
    LogViewer: {
      type: 'object',
      properties: {
        component: { const: 'LogViewer' },
        entries: { $ref: '#/$defs/AbsoluteBinding' },
      },
      required: ['component', 'entries'],
    },
  },
  functions: {},
  $defs: {
    anyComponent: {
      oneOf: [
        { $ref: '#/components/Markdown' },
        { $ref: '#/components/Table' },
        { $ref: '#/components/Metric' },
        { $ref: '#/components/LineChart' },
        { $ref: '#/components/LogViewer' },
      ],
    },
    anyFunction: false,
    AbsoluteBinding: absoluteBinding(),
    TextValue: textValue(),
  },
}

// `agent_to_renderer.json` points Component at the relative `catalog.json`.
// That single pointer cannot express two catalogs. Expose Basic under that
// name for the envelope's other references, and replace only the Component
// union below with an explicit Basic-or-Zeus branch list.
const basicForCatalog = JSON.parse(JSON.stringify(basicSupported))
basicForCatalog.$id = 'https://a2ui.org/specification/v1_0/catalog.json'
basicForCatalog.$defs = {
  ...(basicForCatalog.$defs || {}),
  ...zeus.$defs,
  anyComponent: {
    oneOf: [
      ...SUPPORTED_BASIC.map(name => ({ $ref: `#/components/${name}` })),
      ...zeus.$defs.anyComponent.oneOf,
    ],
  },
  anyFunction: false,
}

const agentSchema = stripDocumentation(JSON.parse(JSON.stringify(agent)))
const defs = agentSchema.$defs

function zeusRef(name) {
  return { $ref: `${ZEUS_CATALOG_ID}#/components/${name}` }
}

function zeusComponent(name) {
  const properties = { component: { const: name } }
  properties['@catalogId'] = { const: ZEUS_CATALOG_ID }
  return {
    type: 'object',
    required: ['component', '@catalogId'],
    properties,
    allOf: [
      { $ref: 'common_types.json#/$defs/ComponentCommon' },
      zeusRef(name),
    ],
    unevaluatedProperties: false,
  }
}

defs.Component = {
  oneOf: [
    {
      type: 'object',
      required: ['component'],
      properties: { component: { const: 'Text' } },
      allOf: [
        { $ref: 'common_types.json#/$defs/ComponentCommon' },
        { $ref: `${basic.catalogId}#/components/Text` },
      ],
      unevaluatedProperties: false,
    },
    {
      type: 'object',
      required: ['component'],
      properties: { component: { const: 'Row' } },
      allOf: [
        { $ref: 'common_types.json#/$defs/ComponentCommon' },
        { $ref: `${basic.catalogId}#/components/Row` },
      ],
      unevaluatedProperties: false,
    },
    {
      type: 'object',
      required: ['component'],
      properties: { component: { const: 'Column' } },
      allOf: [
        { $ref: 'common_types.json#/$defs/ComponentCommon' },
        { $ref: `${basic.catalogId}#/components/Column` },
      ],
      unevaluatedProperties: false,
    },
    {
      type: 'object',
      required: ['component'],
      properties: { component: { const: 'Card' } },
      allOf: [
        { $ref: 'common_types.json#/$defs/ComponentCommon' },
        { $ref: `${basic.catalogId}#/components/Card` },
      ],
      unevaluatedProperties: false,
    },
    {
      type: 'object',
      required: ['component'],
      properties: { component: { const: 'Button' } },
      allOf: [
        { $ref: 'common_types.json#/$defs/ComponentCommon' },
        { $ref: `${basic.catalogId}#/components/Button` },
      ],
      unevaluatedProperties: false,
    },
    {
      type: 'object',
      required: ['component'],
      properties: { component: { const: 'TextField' } },
      allOf: [
        { $ref: 'common_types.json#/$defs/ComponentCommon' },
        { $ref: `${basic.catalogId}#/components/TextField` },
      ],
      unevaluatedProperties: false,
    },
    {
      type: 'object',
      required: ['component'],
      properties: { component: { const: 'ChoicePicker' } },
      allOf: [
        { $ref: 'common_types.json#/$defs/ComponentCommon' },
        { $ref: `${basic.catalogId}#/components/ChoicePicker` },
      ],
      unevaluatedProperties: false,
    },
    ...['Markdown', 'Table', 'Metric', 'LineChart', 'LogViewer'].map(
      zeusComponent,
    ),
  ],
}

const ajv = new Ajv2020({
  allErrors: true,
  strict: false,
  validateFormats: false,
  code: { source: true },
})
ajv.addSchema(common, common.$id)
ajv.addSchema(
  common,
  'https://a2ui.org/specification/v1_0/catalogs/basic/common_types.json',
)
ajv.addSchema(basic, basic.catalogId)
ajv.addSchema(basicForCatalog, basicForCatalog.$id)
ajv.addSchema(zeus, ZEUS_CATALOG_ID)
ajv.addSchema(agentSchema, agent.$id)

const names = [
  'CreateSurfaceMessage',
  'UpdateComponentsMessage',
  'UpdateDataModelMessage',
  'DeleteSurfaceMessage',
]
const out = {}
for (const name of names) {
  const validate = ajv.getSchema(`${agent.$id}#/$defs/${name}`)
  const code = standalone(ajv, validate, { esm: true })
  out[name] = code
}
fs.mkdirSync(generatedRoot, { recursive: true })
for (const [name, code] of Object.entries(out)) {
  const esm = code
    .replace(/^"use strict";/, '')
    .replace(
      /module\.exports = (validate\d+);module\.exports\.default = \1;/,
      'export default $1;',
    )
  fs.writeFileSync(
    path.join(generatedRoot, `${name}.js`),
    inlineAjvRuntime(esm),
  )
}
console.log(
  JSON.stringify(
    Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.length])),
    null,
    2,
  ),
)

function inlineAjvRuntime(source) {
  return source
    .replace(/require\("ajv\/dist\/runtime\/ucs2length"\)/g, 'ucs2length')
    .replace(
      /export default (validate\d+);/,
      `function ucs2length(str) {
  const len = str.length
  let length = 0
  let pos = 0
  let value
  while (pos < len) {
    length++
    value = str.charCodeAt(pos++)
    if (value >= 0xd800 && value <= 0xdbff && pos < len) {
      value = str.charCodeAt(pos)
      if ((value & 0xfc00) === 0xdc00) pos++
    }
  }
  return length
}
export default $1;`,
    )
}
