import type { DemoCoreCandidate } from '../../release/demo-candidates'
import type {
  PackageJsonLike,
  WorkspacePackage,
  WorkspacePackageKind,
} from '../../release/workspace'

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  alignManifestToCore,
  collectConsumerClosures,
  coreFileOverrides,
  corePackageVersions,
  createUiCandidateManifest,
  DEMO_CORE_CANDIDATE_SCHEMA,
  expectedCorePeerRange,
  isPortableRelativePath,
  mergeWorkspaceOverrides,
  portableArchivePath,
  resolveExactBuildTargets,
  tarballPackageProblems,
  validateCoreCandidate,
} from '../../release/demo-candidates'
import { pruneBuildIrrelevantRootDevDependencies } from '../prepare-demo-candidates'

const COMMIT = 'a'.repeat(40)
const DIGEST = 'b'.repeat(64)

function coreCandidate(): DemoCoreCandidate {
  return {
    schema: DEMO_CORE_CANDIDATE_SCHEMA,
    repository: 'baicie/zeus',
    sourceCommit: COMMIT,
    coreVersion: '0.2.0-rc.9',
    target: 'x86_64-unknown-linux-gnu',
    packages: [
      {
        name: '@zeus-js/zeus',
        version: '0.2.0-rc.9',
        repository: 'baicie/zeus',
        commit: COMMIT,
        file: 'archives/zeus.tgz',
        sha256: DIGEST,
      },
      {
        name: '@zeus-js/runtime-dom',
        version: '0.2.0-rc.9',
        repository: 'baicie/zeus',
        commit: COMMIT,
        file: 'archives/runtime-dom.tgz',
        sha256: DIGEST,
      },
    ],
  }
}

function workspacePackage(
  name: string,
  packageJson: PackageJsonLike,
  kind: WorkspacePackageKind = 'package',
): WorkspacePackage {
  return {
    name,
    version: packageJson.version ?? '0.2.0-rc.8',
    dir: `/fixture/${name}`,
    relativeDir: `packages/${name}`,
    packageJsonPath: `/fixture/${name}/package.json`,
    packageJson: {
      name,
      ...packageJson,
    },
    kind,
    isPrimitive: kind === 'primitive',
    isAdvanced: kind === 'advanced',
    isPrivate: false,
  }
}

describe('core candidate contract', () => {
  it('rejects absolute and parent-traversing archive paths', () => {
    const candidate = coreCandidate()
    candidate.packages[0].file = '/tmp/zeus.tgz'

    expect(() => validateCoreCandidate(candidate)).toThrow(
      /portable relative path/,
    )

    candidate.packages[0].file = '../zeus.tgz'

    expect(() => validateCoreCandidate(candidate)).toThrow(
      /portable relative path/,
    )
  })

  it('builds portable file overrides from the candidate list', () => {
    expect(coreFileOverrides(coreCandidate(), '.demo-candidates/core')).toEqual(
      {
        '@zeus-js/zeus': 'file:./.demo-candidates/core/zeus.tgz',
        '@zeus-js/runtime-dom': 'file:./.demo-candidates/core/runtime-dom.tgz',
      },
    )
  })

  it('installs native platform packages from hash-verified extracted directories', () => {
    const candidate = coreCandidate()
    candidate.packages.push({
      name: '@zeus-js/compiler-native-linux-x64-gnu',
      version: '0.2.0-rc.9',
      repository: 'baicie/zeus',
      commit: COMMIT,
      file: 'archives/native-linux.tgz',
      sha256: DIGEST,
    })
    expect(coreFileOverrides(candidate, '.demo-candidates/core')).toMatchObject(
      {
        '@zeus-js/compiler-native-linux-x64-gnu':
          'file:./.demo-candidates/core/extracted/zeus-js-compiler-native-linux-x64-gnu',
      },
    )
  })
})

describe('candidate install root', () => {
  it('removes docs, lint and release tooling that the build never consumes', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zeus-ui-demo-root-'))
    try {
      fs.writeFileSync(
        path.join(root, 'package.json'),
        JSON.stringify(
          {
            name: 'ui',
            devDependencies: {
              vitepress: '^1.6.4',
              eslint: '^10.5.0',
              tsup: '8.5.1',
              typescript: '^6.0.3',
            },
          },
          null,
          2,
        ),
      )

      expect(pruneBuildIrrelevantRootDevDependencies(root)).toEqual([
        'eslint',
        'vitepress',
      ])
      expect(
        JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
          .devDependencies,
      ).toEqual({
        tsup: '8.5.1',
        typescript: '^6.0.3',
      })
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('workspace alignment', () => {
  it('aligns every dependency field and recomputes only the Zeus peer range', () => {
    const candidate = coreCandidate()
    const versions = corePackageVersions(candidate)
    const aligned = alignManifestToCore(
      {
        dependencies: {
          '@zeus-js/zeus': '0.2.0-rc.8',
          react: '^19.0.0',
        },
        devDependencies: {
          '@zeus-js/runtime-dom': '0.2.0-rc.8',
        },
        peerDependencies: {
          '@zeus-js/zeus': '0.2.0-rc.8',
          react: '>=18 || >=19',
        },
      },
      versions,
      expectedCorePeerRange(candidate),
    )

    expect(aligned.changed).toBe(true)
    expect(aligned.packageJson).toMatchObject({
      dependencies: {
        '@zeus-js/zeus': '0.2.0-rc.9',
        react: '^19.0.0',
      },
      devDependencies: {
        '@zeus-js/runtime-dom': '0.2.0-rc.9',
      },
      peerDependencies: {
        '@zeus-js/zeus': '0.2.0-rc.9',
        react: '>=18 || >=19',
      },
    })
  })

  it('fails when a declared Core package is absent from the candidate', () => {
    expect(() =>
      alignManifestToCore(
        {
          dependencies: {
            '@zeus-js/missing': '0.2.0-rc.8',
          },
        },
        corePackageVersions(coreCandidate()),
        '0.2.0-rc.9',
      ),
    ).toThrow(/no package in the Core candidate/)
  })

  it('merges overrides without losing existing workspace entries', () => {
    const merged = mergeWorkspaceOverrides(
      {
        packages: ['packages/*'],
        overrides: {
          chokidar: '4.0.2',
        },
      },
      {
        '@zeus-js/zeus': 'file:./.demo-candidates/core/zeus.tgz',
      },
    )

    expect(merged).toMatchObject({
      packages: ['packages/*'],
      overrides: {
        chokidar: '4.0.2',
        '@zeus-js/zeus': 'file:./.demo-candidates/core/zeus.tgz',
      },
    })
  })

  it('refuses to replace an existing override with different bytes', () => {
    expect(() =>
      mergeWorkspaceOverrides(
        {
          overrides: {
            '@zeus-js/zeus': 'file:./old.tgz',
          },
        },
        {
          '@zeus-js/zeus': 'file:./new.tgz',
        },
      ),
    ).toThrow(/already overrides/)
  })
})

describe('consumer closure', () => {
  it('walks advanced and transitive workspace dependencies', () => {
    const packages = [
      workspacePackage(
        '@zeus-web/data-grid',
        {
          dependencies: {
            '@zeus-web/virtual': 'workspace:*',
            '@zeus-web/button': 'workspace:*',
          },
        },
        'advanced',
      ),
      workspacePackage(
        '@zeus-web/virtual',
        {
          dependencies: {
            '@zeus-web/zeus-compat': 'workspace:*',
          },
        },
        'advanced',
      ),
      workspacePackage('@zeus-web/button', {}, 'primitive'),
      workspacePackage('@zeus-web/zeus-compat', {}),
    ]
    const result = collectConsumerClosures(packages, {
      admin: {
        dependencies: {
          '@zeus-web/data-grid': '0.2.0-rc.8',
        },
      },
      ai: {
        dependencies: {
          '@zeus-web/button': '0.2.0-rc.8',
        },
      },
    })

    expect(result).toEqual([
      {
        consumer: 'admin',
        direct: ['@zeus-web/data-grid'],
        closure: [
          '@zeus-web/button',
          '@zeus-web/data-grid',
          '@zeus-web/virtual',
          '@zeus-web/zeus-compat',
        ],
      },
      {
        consumer: 'ai',
        direct: ['@zeus-web/button'],
        closure: ['@zeus-web/button'],
      },
    ])
  })

  it('fails a consumer that names a package absent from the workspace', () => {
    expect(() =>
      collectConsumerClosures([], {
        admin: {
          dependencies: {
            '@zeus-web/missing': '0.2.0-rc.8',
          },
        },
      }),
    ).toThrow(/missing workspace package/)
  })
})

describe('exact build targets', () => {
  const packages = [
    {
      shortName: 'button',
      fullName: '@zeus-web/button',
    },
    {
      shortName: 'button-group',
      fullName: '@zeus-web/button-group',
    },
  ]

  it('does not use prefix fallback', () => {
    expect(() => resolveExactBuildTargets(packages, ['but'])).toThrow(
      /does not name a workspace package/,
    )
  })

  it('accepts short and full exact names without duplicates', () => {
    expect(
      resolveExactBuildTargets(packages, [
        'button',
        '@zeus-web/button',
        '@zeus-web/button-group',
      ]).map(pkg => pkg.fullName),
    ).toEqual(['@zeus-web/button', '@zeus-web/button-group'])
  })
})

describe('ui candidate manifest', () => {
  it('keeps archive references stable when the candidate root moves', () => {
    expect(
      portableArchivePath(
        '/tmp/first-candidate/ui-candidate.json',
        '/tmp/first-candidate/archives/button.tgz',
      ),
    ).toBe('archives/button.tgz')
    expect(
      portableArchivePath(
        '/tmp/second-candidate/ui-candidate.json',
        '/tmp/second-candidate/archives/button.tgz',
      ),
    ).toBe('archives/button.tgz')
  })

  it('keeps archive paths portable and output deterministic', () => {
    const core = coreCandidate()
    const first = createUiCandidateManifest({
      sourceCommit: COMMIT,
      core,
      coreManifestSha256: DIGEST,
      consumers: [
        {
          consumer: 'admin',
          direct: ['@zeus-web/button'],
          closure: ['@zeus-web/button'],
        },
      ],
      packages: [
        {
          name: '@zeus-web/button',
          version: '0.2.0-rc.8',
          repository: 'baicie/zeus-ui',
          commit: COMMIT,
          file: 'archives/zeus-web-button.tgz',
          sha256: DIGEST,
        },
      ],
      lockfileSha256: DIGEST,
      pnpmVersion: '10.33.4',
    })
    const second = createUiCandidateManifest({
      sourceCommit: COMMIT,
      core,
      coreManifestSha256: DIGEST,
      consumers: [
        {
          consumer: 'admin',
          direct: ['@zeus-web/button'],
          closure: ['@zeus-web/button'],
        },
      ],
      packages: [
        {
          name: '@zeus-web/button',
          version: '0.2.0-rc.8',
          repository: 'baicie/zeus-ui',
          commit: COMMIT,
          file: 'archives/zeus-web-button.tgz',
          sha256: DIGEST,
        },
      ],
      lockfileSha256: DIGEST,
      pnpmVersion: '10.33.4',
    })

    expect(first).toEqual(second)
    expect(isPortableRelativePath(first.packages[0].file)).toBe(true)
    expect(first.closure).toEqual(['@zeus-web/button'])
  })
})

describe('tarball validation', () => {
  it('rejects unresolved workspace protocol and missing export output', () => {
    const problems = tarballPackageProblems({
      expectedName: '@zeus-web/button',
      expectedVersion: '0.2.0-rc.8',
      packageJson: {
        name: '@zeus-web/button',
        version: '0.2.0-rc.8',
        dependencies: {
          '@zeus-web/zeus-compat': 'workspace:*',
        },
        exports: {
          '.': {
            import: './dist/index.js',
          },
        },
      },
      files: ['package.json'],
    })

    expect(problems).toEqual([
      'tarball includes no dist/ file',
      'dependencies.@zeus-web/zeus-compat still uses workspace:*',
      'exports target dist/index.js is missing from the tarball',
    ])
  })
})
