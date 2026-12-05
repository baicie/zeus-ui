/**
 * Hard input bounds for the GenUI subset.
 *
 * A model, a remote peer, or a buggy host can otherwise send one message with
 * an unbounded graph, a million table rows, or a line chart whose point list
 * exceeds the engine's argument limits. Every limit is deliberately a
 * product-visible number rather than an implicit implementation detail: the
 * diagnostic path identifies the exact field, and hosts can decide whether to
 * split the payload or request a narrower view.
 *
 * These bounds apply to wire input and to data resolved from path bindings.
 * They are not a substitute for catalog field validation; they only keep the
 * renderer inside bounded work.
 */
export const GENUI_LIMITS = Object.freeze({
  /** Maximum serialized UTF-8 size of one inbound envelope. */
  maxMessageBytes: 512 * 1024,
  /** Maximum number of component definitions in one surface or update. */
  maxComponents: 1_000,
  /** Maximum graph depth from `root`. */
  maxGraphDepth: 64,
  /** Maximum number of IDs in one `children` list. */
  maxChildren: 256,
  /** Maximum nesting depth of one JSON value (data model, action context). */
  maxJsonDepth: 64,
  /** Maximum total values in one inbound message. */
  maxJsonNodes: 50_000,
  /** Maximum number of properties in one object. */
  maxObjectKeys: 1_024,
  /** Maximum number of items in one JSON array. */
  maxArrayItems: 10_000,
  /** Maximum string length in a definition or data model. */
  maxStringLength: 64 * 1024,
  /** Maximum table rows passed to the grid. */
  maxTableRows: 2_000,
  /** Maximum table columns. */
  maxTableColumns: 64,
  /** Maximum log entries. */
  maxLogEntries: 2_000,
  /** Maximum line-chart points. */
  maxChartPoints: 10_000,
  /** Maximum options in a ChoicePicker. */
  maxOptions: 256,
  /** Maximum bytes of an individual log line. */
  maxLogTextBytes: 16 * 1024,
})

export type GenUiLimits = typeof GENUI_LIMITS

const encoder = new TextEncoder()

/** UTF-8 byte length without constructing an intermediate substring. */
export function byteLength(value: string): number {
  return encoder.encode(value).byteLength
}
