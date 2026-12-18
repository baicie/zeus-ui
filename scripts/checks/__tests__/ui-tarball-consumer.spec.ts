import type {
  CandidateTarball,
  PackageManifest,
} from '../release/ui-tarball-consumer'

import { Buffer } from 'node:buffer'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  assertPathInside,
  assertSafeWorkspaceRemoval,
  computeTarballDigest,
  createIsolatedWorkspace,
  formatMissingRequirements,
  inspectExports,
  isPathInside,
  removeIsolatedWorkspace,
  resolveDependencyClosure,
  resolveReportPath,
  safePackageFile,
  sanitizeReportValue,
  satisfiesVersion,
  validateCandidateTarballEntries,
  validateComponentsSchema,
  validateCssFile,
  validatePackedManifest,
  validateTarballDigest,
  validateTarballEntries,
  validateTarEntryPath,
} from '../release/ui-tarball-consumer'

const repoRoot = process.cwd()

describe('isolated consumer workspace', () => {
  it('creates the workspace in a temp directory outside the repository and removes it safely', () => {
    const workspace = createIsolatedWorkspace(repoRoot)
    try {
      expect(isPathInside(repoRoot, workspace.root)).toBe(false)
      expect(workspace.root).toContain('zeus-ui-tarball-browser-')
      expect(workspace.root).toContain(workspace.prefix)
      expect(workspace.tempBase).toBe(tmpdir())
      expect(existsSync(workspace.root)).toBe(true)
      expect(existsSync(workspace.consumer)).toBe(true)
      expect(existsSync(workspace.tarballs)).toBe(true)
      expect(existsSync(workspace.verify)).toBe(true)
    } finally {
      removeIsolatedWorkspace(workspace, { repoRoot })
    }
    expect(existsSync(workspace.root)).toBe(false)
  })

  it('refuses a temp root inside the repository', () => {
    expect(() =>
      createIsolatedWorkspace(repoRoot, { tempRoot: join(repoRoot, 'temp') }),
    ).toThrow(/outside the repository/)
  })

  it('only removes the dedicated mkdtemp root recorded at creation', () => {
    const workspace = createIsolatedWorkspace(repoRoot)
    try {
      expect(() =>
        assertSafeWorkspaceRemoval(workspace, { repoRoot }),
      ).not.toThrow()

      // 宽泛基座（tmpdir 本身）与会话内子目录都不是本次专用根。
      expect(() =>
        assertSafeWorkspaceRemoval(
          { ...workspace, root: workspace.tempBase },
          { repoRoot },
        ),
      ).toThrow(/direct child/)
      expect(() =>
        removeIsolatedWorkspace(
          { ...workspace, root: workspace.consumer },
          { repoRoot },
        ),
      ).toThrow(/direct child/)
      expect(existsSync(workspace.root)).toBe(true)

      // 前缀不匹配或基座落在仓库内都拒绝删除。
      expect(() =>
        assertSafeWorkspaceRemoval(
          { ...workspace, prefix: 'other-prefix-' },
          { repoRoot },
        ),
      ).toThrow(/dedicated mkdtemp root/)
      expect(() =>
        assertSafeWorkspaceRemoval(
          { ...workspace, tempBase: repoRoot, root: join(repoRoot, 'temp') },
          { repoRoot },
        ),
      ).toThrow(/inside the repository/)

      expect(() =>
        assertPathInside(workspace.root, workspace.consumer),
      ).not.toThrow()
      expect(() =>
        assertPathInside(workspace.root, join(workspace.root, '..', 'escape')),
      ).toThrow(/escapes/)
    } finally {
      removeIsolatedWorkspace(workspace, { repoRoot })
    }
    expect(existsSync(workspace.root)).toBe(false)
  })
})

describe('tarball path safety', () => {
  it('rejects escaping, absolute and backslash tar entries', () => {
    expect(validateTarEntryPath('package/dist/index.js')).toEqual([])
    expect(validateTarEntryPath('../evil.js').join(' ')).toMatch(
      /escapes package root/,
    )
    expect(
      validateTarEntryPath('package/dist/../src/index.ts').join(' '),
    ).toMatch(/escapes package root/)
    expect(validateTarEntryPath('/etc/passwd').join(' ')).toMatch(/absolute/)
    expect(validateTarEntryPath('package\\dist\\index.js').join(' ')).toMatch(
      /backslashes/,
    )
    expect(validateTarEntryPath('other/package.json').join(' ')).toMatch(
      /outside package\//,
    )
  })

  it('rejects tarballs that ship source files or lack a manifest', () => {
    expect(
      validateTarballEntries(['package/package.json', 'package/dist/index.js']),
    ).toEqual([])
    const errors = validateTarballEntries([
      'package/package.json',
      'package/src/dialog.tsx',
      'package/dist/index.js',
    ])
    expect(errors.join(' ')).toMatch(
      /unexpected file: package\/src\/dialog\.tsx/,
    )

    expect(
      validateCandidateTarballEntries([
        'package/package.json',
        'package/dist/index.js',
      ]),
    ).toEqual([])
    expect(
      validateCandidateTarballEntries(['package/dist/index.js']).join(' '),
    ).toMatch(/missing package\/package\.json/)
  })

  it('rejects export targets that escape the package', () => {
    const manifest: PackageManifest = {
      name: '@zeus-web/fixture',
      version: '1.0.0',
      type: 'module',
      exports: { '.': { import: './../../evil.js' } },
    }
    const result = inspectExports(
      manifest,
      ['package/package.json'],
      () => undefined,
    )
    expect(result.errors.join(' ')).toMatch(/unsafe path/)
    expect(safePackageFile('./dist/index.js')).toBe('package/dist/index.js')
    expect(safePackageFile('./../../evil.js')).toBeUndefined()
  })
})

describe('tarball digest', () => {
  const digest = computeTarballDigest(Buffer.from('x'))

  it('computes sha256, sha512 integrity and byte length', () => {
    expect(digest.sha256).toBe(
      '2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881',
    )
    expect(digest.integrity.startsWith('sha512-')).toBe(true)
    expect(digest.bytes).toBe(1)
    expect(validateTarballDigest(digest)).toEqual([])
    expect(validateTarballDigest(digest, { sha256: digest.sha256 })).toEqual([])
  })

  it('blocks a missing digest and a mismatched expected digest', () => {
    expect(validateTarballDigest(undefined).join(' ')).toMatch(
      /digest is missing/,
    )
    expect(
      validateTarballDigest({ sha256: '', integrity: '', bytes: 0 }).join(' '),
    ).toMatch(/digest is missing/)
    expect(
      validateTarballDigest(digest, { sha256: '0'.repeat(64) }).join(' '),
    ).toMatch(/sha256 mismatch/)
    expect(
      validateTarballDigest(digest, { sha256: 'not-a-digest' }).join(' '),
    ).toMatch(/invalid/)
  })
})

describe('dependency closure blocking', () => {
  const dialog: PackageManifest = {
    name: '@zeus-web/dialog',
    version: '0.2.0-rc.14',
    dependencies: {
      '@zeus-js/runtime-dom': '0.2.0-rc.13',
      '@zeus-web/zeus-compat': 'workspace:*',
    },
    peerDependencies: { react: '>=18', '@zeus-js/zeus': '0.2.0-rc.13' },
    peerDependenciesMeta: { react: { optional: true } },
  }
  const compat: PackageManifest = {
    name: '@zeus-web/zeus-compat',
    version: '0.2.0-rc.14',
    peerDependencies: { '@zeus-js/zeus': '0.2.0-rc.13' },
  }
  const workspace = new Map<string, PackageManifest>([
    ['@zeus-web/dialog', dialog],
    ['@zeus-web/zeus-compat', compat],
  ])
  const runtimeDom: CandidateTarball = {
    file: '/candidates/zeus-js-runtime-dom-0.2.0-rc.13.tgz',
    manifest: {
      name: '@zeus-js/runtime-dom',
      version: '0.2.0-rc.13',
      dependencies: { '@zeus-js/signal': '0.2.0-rc.13' },
    },
  }
  const zeus: CandidateTarball = {
    file: '/candidates/zeus-js-zeus-0.2.0-rc.13.tgz',
    manifest: { name: '@zeus-js/zeus', version: '0.2.0-rc.13' },
  }
  const signalOld: CandidateTarball = {
    file: '/candidates/zeus-js-signal-0.2.0-rc.12.tgz',
    manifest: { name: '@zeus-js/signal', version: '0.2.0-rc.12' },
  }

  it('blocks and lists required Core tarballs when the candidate directory has none', () => {
    const result = resolveDependencyClosure({
      roots: ['@zeus-web/dialog'],
      workspace,
      candidates: [],
    })
    expect(result.workspaceNeeded).toEqual([
      '@zeus-web/dialog',
      '@zeus-web/zeus-compat',
    ])
    expect(result.errors).toEqual([])
    expect(formatMissingRequirements(result.missing)).toEqual([
      '@zeus-js/runtime-dom@0.2.0-rc.13 (required by @zeus-web/dialog)',
      '@zeus-js/zeus@0.2.0-rc.13 (required by @zeus-web/dialog)',
      '@zeus-js/zeus@0.2.0-rc.13 (required by @zeus-web/zeus-compat)',
    ])
  })

  it('selects candidates and still blocks on missing transitive Core tarballs', () => {
    const result = resolveDependencyClosure({
      roots: ['@zeus-web/dialog'],
      workspace,
      candidates: [runtimeDom, zeus, signalOld],
    })
    expect(result.candidates.map(item => item.manifest.name).sort()).toEqual([
      '@zeus-js/runtime-dom',
      '@zeus-js/zeus',
    ])
    expect(formatMissingRequirements(result.missing)).toEqual([
      '@zeus-js/signal@0.2.0-rc.13 (required by @zeus-js/runtime-dom)',
    ])
  })

  it('resolves when every required Core tarball is supplied', () => {
    const signal: CandidateTarball = {
      file: '/candidates/zeus-js-signal-0.2.0-rc.13.tgz',
      manifest: { name: '@zeus-js/signal', version: '0.2.0-rc.13' },
    }
    const result = resolveDependencyClosure({
      roots: ['@zeus-web/dialog'],
      workspace,
      candidates: [runtimeDom, zeus, signal],
    })
    expect(result.missing).toEqual([])
    expect(result.errors).toEqual([])
    expect(result.candidates.map(item => item.manifest.name).sort()).toEqual([
      '@zeus-js/runtime-dom',
      '@zeus-js/signal',
      '@zeus-js/zeus',
    ])
  })

  it('rejects a candidate whose version does not satisfy the pinned range', () => {
    const wrong: CandidateTarball = {
      file: '/candidates/zeus-js-runtime-dom-0.2.0-rc.12.tgz',
      manifest: { ...runtimeDom.manifest, version: '0.2.0-rc.12' },
    }
    const result = resolveDependencyClosure({
      roots: ['@zeus-web/dialog'],
      workspace,
      candidates: [wrong, zeus],
    })
    expect(formatMissingRequirements(result.missing)).toContain(
      '@zeus-js/runtime-dom@0.2.0-rc.13 (required by @zeus-web/dialog)',
    )
  })

  it('matches the exact, caret, tilde and comparator ranges used by workspace pins', () => {
    expect(satisfiesVersion('0.2.0-rc.13', '0.2.0-rc.13')).toBe(true)
    expect(satisfiesVersion('0.2.0-rc.13', '0.2.0-rc.12')).toBe(false)
    expect(satisfiesVersion('0.2.0-rc.13', '^0.2.0-rc.12')).toBe(true)
    expect(satisfiesVersion('0.3.0', '^0.2.0-rc.12')).toBe(false)
    expect(satisfiesVersion('1.4.2', '~1.4.0')).toBe(true)
    expect(satisfiesVersion('1.5.0', '~1.4.0')).toBe(false)
    expect(satisfiesVersion('19.2.0', '>=18')).toBe(true)
  })
})

describe('packed tarball manifest, exports, styles and schema', () => {
  const entries = [
    'package/package.json',
    'package/dist/index.js',
    'package/dist/index.d.ts',
    'package/dist/styles.css',
    'package/dist/zeus.components.json',
  ]
  const files: Record<string, string> = {
    'package/dist/index.js': 'export const value = 1\n',
    'package/dist/index.d.ts': 'export declare const value: number\n',
    'package/dist/styles.css': ':root { --zw-marker: 1; }\n',
    'package/dist/zeus.components.json': JSON.stringify({
      schemaVersion: 1,
      components: [{ tag: 'zw-dialog' }],
    }),
  }
  const manifest: PackageManifest = {
    name: '@zeus-web/fixture',
    version: '1.0.0',
    type: 'module',
    publishConfig: { access: 'public', provenance: true },
    exports: {
      '.': { types: './dist/index.d.ts', import: './dist/index.js' },
      './styles.css': './dist/styles.css',
      './zeus.components.json': './dist/zeus.components.json',
    },
  }

  it('accepts valid entries, exports, CSS, schema and publish policy', () => {
    expect(validateTarballEntries(entries)).toEqual([])
    expect(
      validatePackedManifest(manifest, { requirePublishPolicy: true }),
    ).toEqual([])
    expect(
      validatePackedManifest(
        { ...manifest, version: '0.2.0-rc.14' },
        { requirePublishPolicy: true },
      ),
    ).toEqual([])
    const result = inspectExports(manifest, entries, path => files[path])
    expect(result.errors).toEqual([])
    expect(result.entries).toEqual([
      '.',
      './styles.css',
      './zeus.components.json',
    ])
    expect(result.jsFiles).toEqual(['package/dist/index.js'])
    expect(result.typeFiles).toEqual(['package/dist/index.d.ts'])
    expect(result.cssFiles).toEqual(['package/dist/styles.css'])
    expect(result.schemaFiles).toEqual(['package/dist/zeus.components.json'])
  })

  it('reports missing entries, empty CSS, malformed schema and workspace leaks', () => {
    const readEmptyCss = (path: string): string | undefined =>
      path === 'package/dist/styles.css' ? '  ' : files[path]
    const emptyCss = inspectExports(manifest, entries, readEmptyCss)
    expect(emptyCss.errors.join(' ')).toMatch(/CSS file is empty/)

    const readBadSchema = (path: string): string | undefined =>
      path === 'package/dist/zeus.components.json'
        ? JSON.stringify({ schemaVersion: 1, components: [] })
        : files[path]
    const badSchema = inspectExports(manifest, entries, readBadSchema)
    expect(badSchema.errors.join(' ')).toMatch(
      /components must be a non-empty array/,
    )

    const missingTypes = inspectExports(
      {
        ...manifest,
        exports: {
          '.': {
            types: './dist/missing.d.ts',
            import: './dist/index.js',
          },
        },
      },
      entries,
      path => files[path],
    )
    expect(missingTypes.errors.join(' ')).toMatch(
      /missing from tarball: \.\/dist\/missing\.d\.ts/,
    )

    const leaking: PackageManifest = {
      ...manifest,
      dependencies: { '@zeus-web/x': 'workspace:*' },
    }
    expect(
      validatePackedManifest(leaking, { requirePublishPolicy: true }).join(' '),
    ).toMatch(/leaks workspace: ranges/)

    const noPolicy = validatePackedManifest(
      { ...manifest, publishConfig: undefined },
      { requirePublishPolicy: true },
    )
    expect(noPolicy.join(' ')).toMatch(/publishConfig\.access must be public/)
    expect(noPolicy.join(' ')).toMatch(/publishConfig\.provenance must be true/)

    expect(validateCssFile('x.css', ':root { --a: 1; }')).toEqual([])
    expect(validateCssFile('x.css', '@import "./tokens.css";')).toEqual([])
    expect(validateCssFile('x.css', 'not css')).toHaveLength(1)
    expect(validateComponentsSchema('x.json', '{}').join(' ')).toMatch(
      /schemaVersion/,
    )
  })

  it('expands wildcard style exports and validates every matched CSS file', () => {
    const wildcardManifest: PackageManifest = {
      ...manifest,
      exports: { './components/*.css': './dist/components/*.css' },
    }
    const wildcardEntries = [
      'package/package.json',
      'package/dist/components/dialog.css',
      'package/dist/components/button.css',
    ]
    const readWildcard = (path: string): string | undefined =>
      path.endsWith('/button.css') ? '' : ':root { --zw-a: 1; }\n'
    const result = inspectExports(
      wildcardManifest,
      wildcardEntries,
      readWildcard,
    )
    expect(result.cssFiles).toEqual([
      'package/dist/components/dialog.css',
      'package/dist/components/button.css',
    ])
    expect(result.errors.join(' ')).toMatch(
      /package\/dist\/components\/button\.css: CSS file is empty/,
    )
    const unmatched = inspectExports(
      wildcardManifest,
      ['package/package.json'],
      () => undefined,
    )
    expect(unmatched.errors.join(' ')).toMatch(/missing from tarball/)
  })
})

describe('report path guard', () => {
  it('keeps reports inside the repository temp directory', () => {
    expect(
      resolveReportPath('/repo', 'temp/ui-tarball-browser-report.json'),
    ).toMatch(/temp[\\/]ui-tarball-browser-report\.json$/)
    expect(() => resolveReportPath('/repo', '../escape.json')).toThrow(/inside/)
    expect(() => resolveReportPath('/repo', 'packages/escape.json')).toThrow(
      /inside/,
    )
    expect(() => resolveReportPath('/repo', 'temp')).toThrow(/inside/)
  })
})

describe('report redaction', () => {
  it('strips temp roots, repository paths and local ports from report text and nested values', () => {
    const workspace = createIsolatedWorkspace(repoRoot)
    try {
      const port = 43123
      const raw = {
        status: 'failed',
        specOutput: `FAIL ${workspace.root}/consumer/app/main.ts ${repoRoot}/scripts/check.ts os temp ${tmpdir()}/scratch http://127.0.0.1:${port}/ 127.0.0.1:${port} 127.0.0.1:${port + 1}`,
        errors: [`could not read ${workspace.root}/tarballs/ui.tgz`],
        browser: {
          engines: ['chromium'],
          specExit: 1,
          results: {
            url: `http://127.0.0.1:${port}/`,
            error: `at ${workspace.root}/consumer/app/main.ts:1:2`,
          },
        },
      }
      const sanitized = sanitizeReportValue(raw, [
        repoRoot,
        tmpdir(),
        workspace.root,
      ])
      const text = JSON.stringify(sanitized)
      expect(text).not.toContain(workspace.root)
      expect(text).not.toContain(repoRoot)
      expect(text).not.toContain(tmpdir())
      expect(text).not.toContain(`127.0.0.1:${port}`)
      expect(text).not.toContain(`127.0.0.1:${port + 1}`)
      expect(text).not.toContain('http://')
      expect(text).toContain('<redacted-local-url>')
      expect(text).toContain('<redacted-path>/consumer/app/main.ts')
      expect(sanitized.status).toBe('failed')
      expect(sanitized.browser.specExit).toBe(1)
      expect(sanitized.specOutput).toContain('FAIL')
    } finally {
      removeIsolatedWorkspace(workspace, { repoRoot })
    }
  })
})
