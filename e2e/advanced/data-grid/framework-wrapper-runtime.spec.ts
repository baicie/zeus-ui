import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'

import { describe, expect, it } from 'vitest'

const distRoot = resolve(process.cwd(), 'packages/advanced/data-grid/dist')
const wrapperEntries = ['react/index.js', 'vue/index.js'] as const
const wcEntrySuffix = `${sep}wc${sep}zw-data-grid.entry.js`
const built =
  existsSync(resolve(distRoot, 'wc/zw-data-grid.entry.js')) &&
  wrapperEntries.every(entry => existsSync(resolve(distRoot, entry)))

function collectGraph(entry: string): Map<string, string> {
  const files = new Map<string, string>()
  const pending = [resolve(distRoot, entry)]
  while (pending.length > 0) {
    const file = pending.pop()!
    if (files.has(file)) continue
    const source = readFileSync(file, 'utf8')
    files.set(file, source)
    for (const match of source.matchAll(
      /(?:from|import)\s*(?:\(\s*)?["']([^"']+)["']/g,
    )) {
      const specifier = match[1]!
      if (!specifier.startsWith('.')) continue
      pending.push(resolve(dirname(file), specifier))
    }
  }
  return files
}

describe.skipIf(!built)(
  'dataGrid React/Vue wrappers do not own a second reactive runtime (requires built dist)',
  () => {
    it.each(wrapperEntries)(
      '%s reaches the shared lazy WC entry instead of bundling reactivity',
      entry => {
        const files = collectGraph(entry)
        const wcEntry = [...files.keys()].find(file =>
          file.endsWith(wcEntrySuffix),
        )
        expect(wcEntry).toBeDefined()

        for (const [file, source] of files) {
          expect(source, file).not.toMatch(
            /function\s+(?:createSignal|createEffect|createRoot|createMemo|batch)\s*\(/,
          )
          const wrapperOwned =
            file.startsWith(resolve(distRoot, 'react') + sep) ||
            file.startsWith(resolve(distRoot, 'vue') + sep)
          if (!wrapperOwned) continue
          expect(source, file).not.toMatch(
            /@zeus-js\/(?:zeus|runtime-dom)(?:\b|["'])/,
          )
        }

        const runtimeSource = files.get(wcEntry!)!
        expect(runtimeSource).toContain('@zeus-js/zeus')
        expect(runtimeSource).toContain('@zeus-js/runtime-dom')
      },
    )
  },
)
