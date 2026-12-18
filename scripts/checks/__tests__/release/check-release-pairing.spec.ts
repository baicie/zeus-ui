import type { OnlinePairingInput } from '../../release/check-release-pairing'
/**
 * The Core-anchored pairing protocol, tested against real git commits.
 *
 * ## Why these use a real repository
 *
 * The previous protocol's tests all passed while the protocol was impossible to
 * satisfy. Every case supplied its own `uiCommit` and its own record, so the
 * self-reference — a commit writing its own SHA into itself — could not appear.
 * Mocking the inputs is exactly what hid the defect.
 *
 * So the constructibility test builds two throwaway git repositories, commits a
 * UI candidate, then commits Core's record naming that candidate's real SHA,
 * and asks the checker whether the pair verifies. If the protocol cannot be
 * constructed that way, the test fails.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'

import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'
import {
  buildPairingReport,
  compareExpectedCoreCommit,
  CORE_PAIRING_SCHEMA,
  evaluateCandidateToFinal,
  evaluateCandidateToFinalFromGit,
  evaluatePairing,
  evaluateStatic,
  listCorePins,
  runCli,
} from '../../release/check-release-pairing'

const VERSION = '0.2.0-rc.0'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

function temporary(prefix: string): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  roots.push(directory)
  return directory
}

/** A UI tree with one package pinning Core at `version`. */
function uiTree(version = VERSION, pins: Record<string, string> = {}): string {
  const root = temporary('zeus-ui-pairing-')
  fs.mkdirSync(path.join(root, 'packages/primitives/button'), {
    recursive: true,
  })
  fs.writeFileSync(
    path.join(root, 'packages/primitives/button/package.json'),
    `${JSON.stringify(
      {
        name: '@zeus-web/button',
        version,
        dependencies: {
          '@zeus-js/runtime-dom': version,
          '@zeus-js/vite-plugin': '0.0.5',
          ...pins,
        },
        peerDependencies: { '@zeus-js/zeus': version },
      },
      null,
      2,
    )}\n`,
  )
  return root
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function initRepo(directory: string): void {
  git(directory, ['init', '-q'])
  git(directory, ['config', 'user.email', 'test@example.com'])
  git(directory, ['config', 'user.name', 'test'])
}

function coreRecord(overrides: Record<string, unknown> = {}): string {
  return `${JSON.stringify(
    {
      schema: CORE_PAIRING_SCHEMA,
      coreVersion: VERSION,
      uiCommit: 'a'.repeat(40),
      uiVersion: VERSION,
      verifiedAt: '2026-11-16T00:00:00.000Z',
      ...overrides,
    },
    null,
    2,
  )}\n`
}

/** A full online input with the network replaced by explicit answers. */
function onlineInput(
  overrides: Partial<OnlinePairingInput> = {},
): OnlinePairingInput {
  const uiCommit = 'c'.repeat(40)
  return {
    uiRoot: uiTree(),
    uiVersion: VERSION,
    /*
     * Required since Protocol v2: the Core version is its own input and is
     * never defaulted from the UI version. Here the two coincide, which v2
     * allows.
     */
    coreVersion: VERSION,
    uiCommit,
    resolveCoreTag: () => 'd'.repeat(40),
    /*
     * No amendment by default. Without this, the amendment lookup falls back to
     * the real GitHub resolver and the test blocks on a network call — which
     * timed out on Windows and only there, because the machine happened to have
     * a `gh` that waited.
     */
    resolvePairTag: () => undefined,
    readCoreFile: () => coreRecord({ uiCommit }),
    /*
     * The release checkout is not necessarily a git repository in these
     * fixtures. The artifact identity is injected so the comparison under test
     * is the pairing rule, not the fixture's filesystem shape.
     */
    readUiArtifact: (_root, expected) => ({
      commit: expected,
      tree: 'a'.repeat(40),
      lockfileSha256: 'b'.repeat(64),
    }),
    verifyUiCandidate: () => ({
      state: 'FOUND',
      tree: 'a'.repeat(40),
      lockfileSha256: 'b'.repeat(64),
    }),
    ...overrides,
  }
}

/*
 * The half that runs in a pull request. It must not need a Core tag, because
 * the tag does not exist until after the Core release, which is after this PR.
 */
describe('static checks need no network', () => {
  it('passes a tree whose pins match the version line', () => {
    const result = evaluateStatic({
      uiRoot: uiTree(),
      uiVersion: VERSION,
      coreVersion: VERSION,
    })
    expect(result.errors).toEqual([])
    expect(result.ok).toBe(true)
    expect(result.channel).toBe('rc')
  })

  it('fails a pinned package at the wrong version, without asking GitHub', () => {
    const result = evaluateStatic({
      uiRoot: uiTree(VERSION, { '@zeus-js/router': '0.1.1-beta.20' }),
      uiVersion: VERSION,
      coreVersion: VERSION,
    })
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/@zeus-js\/router/)
  })

  /*
   * Protocol v2 reversed this assertion.
   *
   * v1 required `coreVersion === uiVersion` and this test pinned that as
   * correct. Core and UI are separate version lines — Core is 0.2.0-rc.5, UI
   * is 0.1.0-beta.35 — so the requirement rejected every real release. What
   * the check must do instead is hold the pins to the Core version the release
   * names.
   *
   * The fixture's pins are at VERSION, so naming a different Core version is
   * a pin mismatch. The message must say *that*, not "one version line".
   */
  it('holds the pins to the Core version the release names', () => {
    const result = evaluateStatic({
      uiRoot: uiTree(),
      uiVersion: VERSION,
      coreVersion: '0.2.0',
    })

    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/paired Core version 0\.2\.0/)
    expect(result.errors.join(' ')).not.toMatch(/one version line/)
  })

  it('accepts a Core version that differs from the UI version when pins match', () => {
    // The real pair: UI on its own line, pins on Core's.
    const result = evaluateStatic({
      uiRoot: uiTree(),
      uiVersion: '0.1.0-beta.35',
      coreVersion: VERSION,
    })

    expect(result.errors.join(' ')).not.toMatch(/one version line/)
    expect(result.errors.join(' ')).not.toMatch(/paired Core version/)
  })

  it('requires a Core version rather than assuming the UI one', () => {
    const result = evaluateStatic({
      uiRoot: uiTree(),
      uiVersion: VERSION,
    } as never)

    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/must name the Core version/)
  })

  it('ignores the independent vite-plugin pin', () => {
    const result = evaluateStatic({
      uiRoot: uiTree(),
      uiVersion: VERSION,
      coreVersion: VERSION,
    })
    expect(result.errors.join(' ')).not.toMatch(/vite-plugin/)
  })
})

/*
 * The half that runs at release time. Every failure mode is an error; none of
 * them degrades to a pass.
 */
describe('online pairing', () => {
  it('passes when Core names this release commit', () => {
    const result = evaluatePairing(onlineInput())
    expect(result.errors).toEqual([])
    expect(result.ok).toBe(true)
  })

  it('accepts a squash-merged commit under artifact binding', () => {
    const result = evaluatePairing(
      onlineInput({
        readCoreFile: () => coreRecord({ uiCommit: 'e'.repeat(40) }),
      }),
    )
    expect(result.errors).toEqual([])
    expect(result.ok).toBe(true)
    expect(result.artifact?.commitMatchesDeclared).toBe(false)
    expect(result.artifact?.declaredUiCommit).toBe('e'.repeat(40))
    expect(result.artifact?.tree).toBe('a'.repeat(40))
    expect(result.artifact?.lockfileSha256).toBe('b'.repeat(64))
  })

  it('fails when the release checkout is not the release commit', () => {
    const result = evaluatePairing(
      onlineInput({
        readUiArtifact: () => ({
          commit: 'f'.repeat(40),
          tree: 'a'.repeat(40),
          lockfileSha256: 'b'.repeat(64),
        }),
      }),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(
      /checked tree must be the release commit/,
    )
  })

  it('fails when the source identity cannot be computed', () => {
    const result = evaluatePairing(
      onlineInput({ readUiArtifact: () => undefined }),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/source identity is unknown/)
  })

  it('fails when the Core tag cannot be resolved', () => {
    const result = evaluatePairing(
      onlineInput({ resolveCoreTag: () => undefined }),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/cannot be resolved/)
  })

  it('fails when the tagged commit has no record', () => {
    const result = evaluatePairing(
      onlineInput({ readCoreFile: () => undefined }),
    )
    expect(result.ok).toBe(false)
    /*
     * Both directories, because Core moved the record to `meta/release/pairing`
     * and the tags created before the move carry the old path permanently.
     */
    expect(result.errors.join(' ')).toMatch(/has no meta\/release\/pairing/)
    expect(result.errors.join(' ')).toMatch(
      /release-pairing\/v0\.2\.0-rc\.0\.json/,
    )
  })

  it('fails when the record is not JSON', () => {
    const result = evaluatePairing(
      onlineInput({ readCoreFile: () => '{not json' }),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/not valid JSON/)
  })

  it('fails when the record has the wrong schema', () => {
    const result = evaluatePairing(
      onlineInput({
        readCoreFile: () =>
          JSON.stringify({ schema: 'other', uiCommit: 'c'.repeat(40) }),
      }),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/schema/)
  })

  it('fails when the record uiCommit is not a full SHA', () => {
    const result = evaluatePairing(
      onlineInput({ readCoreFile: () => coreRecord({ uiCommit: 'f3b7dce3' }) }),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/40-character SHA/)
  })

  it('fails when the release SHA is not a full SHA', () => {
    const result = evaluatePairing(onlineInput({ uiCommit: 'f3b7dce3' }))
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/release SHA/)
  })

  it('fails when the record version line disagrees', () => {
    const result = evaluatePairing(
      onlineInput({
        readCoreFile: () =>
          coreRecord({
            uiCommit: 'c'.repeat(40),
            uiVersion: '0.2.0',
            coreVersion: '0.2.0',
          }),
      }),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/uiVersion/)
  })

  it('accepts a UI follow-up version in artifact mode', () => {
    const result = evaluatePairing(
      onlineInput({
        uiVersion: '0.2.0-rc.12',
        readCoreFile: () =>
          coreRecord({ uiCommit: 'e'.repeat(40), uiVersion: VERSION }),
      }),
    )
    expect(result.errors).toEqual([])
    expect(result.ok).toBe(true)
    expect(result.artifact?.commitMatchesDeclared).toBe(false)
    expect(result.artifact?.declaredUiVersion).toBe(VERSION)
  })

  /*
   * Beta skips the cross-repository pairing RECORD, not the Core release
   * identity. The Core must be an immutable tagged release before its packages
   * can be used by this publishing consumer.
   */
  it('requires an immutable Core tag but no pairing record for beta', () => {
    const coreCommit = 'd'.repeat(40)
    const result = evaluatePairing(
      onlineInput({
        uiVersion: '0.2.0-beta.1',
        uiRoot: uiTree('0.2.0-beta.1'),
        coreVersion: '0.2.0-beta.1',
        resolveCoreTag: tag => {
          expect(tag).toBe('v0.2.0-beta.1')
          return coreCommit
        },
        readCoreFile: () => {
          throw new Error(
            'beta does not require a cross-repository pair record',
          )
        },
      }),
    )
    expect(result.errors).toEqual([])
    expect(result.ok).toBe(true)
    expect(result.coreCommit).toBe(coreCommit)
  })

  it('fails closed if the beta Core tag is missing', () => {
    const result = evaluatePairing(
      onlineInput({
        uiVersion: '0.2.0-beta.1',
        uiRoot: uiTree('0.2.0-beta.1'),
        coreVersion: '0.2.0-beta.1',
        resolveCoreTag: () => undefined,
      }),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/Core tag .* cannot be resolved/)
  })

  it('still checks the pins for a beta version', () => {
    const result = evaluatePairing(
      onlineInput({
        uiVersion: '0.2.0-beta.1',
        uiRoot: uiTree('0.2.0-beta.1', { '@zeus-js/router': '0.1.1-beta.20' }),
        resolveCoreTag: () => undefined,
      }),
    )
    expect(result.ok).toBe(false)
  })
})

describe('publishing dispatch Core commit', () => {
  const verified = {
    ok: true,
    channel: 'beta' as const,
    coreTag: 'v0.2.0-rc.5',
    coreCommit: 'd'.repeat(40),
    errors: [] as string[],
  }

  it('reports the verified Core tag without inventing a beta pair record', () => {
    const report = buildPairingReport({
      result: verified,
      mode: 'online',
      version: '0.1.0-beta.35',
      coreVersion: '0.2.0-rc.5',
      uiCommit: 'f'.repeat(40),
    })
    expect(report.coreTag).toBe('v0.2.0-rc.5')
    expect(report.coreTagCommit).toBe('d'.repeat(40))
    expect(report.coreCommit).toBe('d'.repeat(40))
    expect(report.pairTag).toBeNull()
  })

  it('marks a squash-merged release as an artifact pair', () => {
    const result = evaluatePairing(
      onlineInput({
        readCoreFile: () => coreRecord({ uiCommit: 'e'.repeat(40) }),
      }),
    )
    const report = buildPairingReport({
      result,
      mode: 'online',
      version: VERSION,
      coreVersion: VERSION,
      uiCommit: 'c'.repeat(40),
    })
    expect(report.pairingMode).toBe('artifact')
    expect(report.artifact?.binding).toBe('tree+lockfile+slsa-provenance')
    expect(report.artifact?.commitMatchesDeclared).toBe(false)
    expect(report.artifact?.tree).toBe('a'.repeat(40))
    expect(report.artifact?.lockfileSha256).toBe('b'.repeat(64))
    expect(report.artifact?.declaredUiVersion).toBe(VERSION)
  })

  it('marks a literal commit match as a direct pair', () => {
    const result = evaluatePairing(onlineInput())
    const report = buildPairingReport({
      result,
      mode: 'online',
      version: VERSION,
      coreVersion: VERSION,
      uiCommit: 'c'.repeat(40),
    })
    expect(report.pairingMode).toBe('direct')
    expect(report.artifact?.commitMatchesDeclared).toBe(true)
  })

  it('accepts the commit actually resolved from the Core tag', () => {
    expect(compareExpectedCoreCommit(verified, 'd'.repeat(40)).ok).toBe(true)
  })

  it('refuses a valid-looking but mismatched dispatch SHA', () => {
    const result = compareExpectedCoreCommit(verified, 'a'.repeat(40))
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/does not match publish dispatch/)
  })

  it('refuses a malformed commit even when the pairing checker passed', () => {
    const result = compareExpectedCoreCommit(verified, 'abcd')
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/full 40-character SHA/)
  })
})

/*
 * The real thing, in real git repositories.
 *
 * This is the test the old protocol could not have passed. It commits a UI
 * candidate, reads its SHA from git, writes Core's record naming that SHA, and
 * verifies the pair — with no commit ever containing its own SHA.
 */
describe('the protocol is constructible', () => {
  /*
   * Two real git repositories, several commits each. The default 5s is a
   * budget for pure computation; this test shells out to git on every
   * assertion setup and takes 6-8s on a loaded machine, which made it the one
   * flaky test in this file rather than a wrong one.
   */
  it(
    'verifies a pair built from two real repositories',
    { timeout: 30_000 },
    () => {
      const uiRoot = temporary('zeus-ui-real-')
      initRepo(uiRoot)
      fs.mkdirSync(path.join(uiRoot, 'packages/primitives/button'), {
        recursive: true,
      })
      fs.writeFileSync(
        path.join(uiRoot, 'packages/primitives/button/package.json'),
        `${JSON.stringify(
          {
            name: '@zeus-web/button',
            version: VERSION,
            dependencies: { '@zeus-js/runtime-dom': VERSION },
          },
          null,
          2,
        )}\n`,
      )
      git(uiRoot, ['add', '-A'])
      git(uiRoot, ['commit', '-qm', 'ui candidate'])
      const uiCommit = git(uiRoot, ['rev-parse', 'HEAD'])

      /*
       * The UI tree contains no pairing record and no copy of its own SHA. That
       * is the property the old protocol violated.
       */
      const tracked = git(uiRoot, ['ls-files'])
      expect(tracked).not.toContain('release-pairing')
      expect(
        fs.readFileSync(path.join(uiRoot, tracked.split('\n')[0]!), 'utf8'),
      ).not.toContain(uiCommit)

      const coreRoot = temporary('zeus-core-real-')
      initRepo(coreRoot)
      fs.mkdirSync(path.join(coreRoot, 'release-pairing'), { recursive: true })
      const recordPath = `release-pairing/v${VERSION}.json`
      fs.writeFileSync(
        path.join(coreRoot, recordPath),
        coreRecord({ uiCommit, firstPublish: ['@zeus-js/i18n'] }),
      )
      git(coreRoot, ['add', '-A'])
      git(coreRoot, ['commit', '-qm', 'core pairing'])
      const coreCommit = git(coreRoot, ['rev-parse', 'HEAD'])

      const result = evaluatePairing({
        uiRoot,
        uiVersion: VERSION,
        coreVersion: VERSION,
        uiCommit,
        resolveCoreTag: tag => (tag === `v${VERSION}` ? coreCommit : undefined),
        /*
         * An amendment lookup is made for every rc release now, not only when
         * the commits differ — that ordering is what stops a superseded
         * candidate from keeping a live direct path. "No amendment" is the
         * answer here, and it has to be injected: the default resolver would
         * reach GitHub.
         */
        resolvePairTag: () => undefined,
        readUiArtifact: (_root, expected) => ({
          commit: expected,
          tree: 'a'.repeat(40),
          lockfileSha256: 'b'.repeat(64),
        }),
        readCoreFile: (commit, file) => {
          if (commit !== coreCommit) return undefined
          const absolute = path.join(coreRoot, file)
          return fs.existsSync(absolute)
            ? fs.readFileSync(absolute, 'utf8')
            : undefined
        },
      })

      expect(result.errors).toEqual([])
      expect(result.ok).toBe(true)
      expect(result.record?.uiCommit).toBe(uiCommit)
    },
  )

  /*
   * And the property that made the old protocol impossible: committing the
   * record changes nothing about the UI commit, so Core can be written after
   * the UI candidate is final.
   */
  /*
   * These two build real repositories and run the checker against them, so
   * they cost far more than a unit-test-shaped timeout allows. Under a full
   * parallel run they exceeded the 5s default and failed for being scheduled
   * next to forty other files, which is not a finding about the code.
   */
  it(
    'lets Core be recorded after the UI commit is final',
    { timeout: 30_000 },
    () => {
      const uiRoot = temporary('zeus-ui-order-')
      initRepo(uiRoot)
      fs.mkdirSync(path.join(uiRoot, 'packages/a'), { recursive: true })
      fs.writeFileSync(
        path.join(uiRoot, 'packages/a/package.json'),
        JSON.stringify({
          name: '@zeus-web/a',
          version: VERSION,
          dependencies: { '@zeus-js/zeus': VERSION },
        }),
      )
      git(uiRoot, ['add', '-A'])
      git(uiRoot, ['commit', '-qm', 'ui'])
      const before = git(uiRoot, ['rev-parse', 'HEAD'])

      /*
       * Writing Core's record in a different repository does not touch the UI
       * tree at all, so the SHA read before is still the SHA released.
       */
      const coreRoot = temporary('zeus-core-order-')
      fs.mkdirSync(path.join(coreRoot, 'release-pairing'), { recursive: true })
      fs.writeFileSync(
        path.join(coreRoot, `release-pairing/v${VERSION}.json`),
        coreRecord({ uiCommit: before }),
      )

      const after = git(uiRoot, ['rev-parse', 'HEAD'])
      expect(after).toBe(before)

      const result = evaluatePairing({
        uiRoot,
        uiVersion: VERSION,
        coreVersion: VERSION,
        uiCommit: after,
        resolveCoreTag: () => 'b'.repeat(40),
        /* No amendment: this pair is direct, so none is ever consulted. */
        resolvePairTag: () => undefined,
        readUiArtifact: (_root, expected) => ({
          commit: expected,
          tree: 'a'.repeat(40),
          lockfileSha256: 'b'.repeat(64),
        }),
        readCoreFile: () =>
          fs.readFileSync(
            path.join(coreRoot, `release-pairing/v${VERSION}.json`),
            'utf8',
          ),
      })
      expect(result.ok).toBe(true)
    },
  )

  /*
   * The Core record's commit is a declaration. A candidate that was never
   * pushed cannot be a release gate anymore: the published artifact is bound by
   * its tree, lockfile and registry provenance instead.
   */
  it('records a declared commit that does not exist in this checkout', () => {
    const uiRoot = uiTree()
    const result = evaluatePairing({
      uiRoot,
      uiVersion: VERSION,
      coreVersion: VERSION,
      uiCommit: 'f'.repeat(40),
      resolveCoreTag: () => 'b'.repeat(40),
      /* No amendment: this pair is direct, so none is ever consulted. */
      resolvePairTag: () => undefined,
      readUiArtifact: (_root, expected) => ({
        commit: expected,
        tree: 'a'.repeat(40),
        lockfileSha256: 'b'.repeat(64),
      }),
      readCoreFile: () => coreRecord({ uiCommit: 'e'.repeat(40) }),
    })
    expect(result.errors).toEqual([])
    expect(result.ok).toBe(true)
    expect(result.artifact?.commitMatchesDeclared).toBe(false)
    expect(result.artifact?.declaredUiCommit).toBe('e'.repeat(40))
  })
})

describe('pin discovery', () => {
  it('finds pins in every dependency field', () => {
    const pins = listCorePins(uiTree())
    const names = pins.map(pin => pin.name)
    expect(names).toContain('@zeus-js/runtime-dom')
    expect(names).toContain('@zeus-js/zeus')
    expect(names).toContain('@zeus-js/vite-plugin')
  })

  /*
   * `pnpm-workspace.yaml` lists `benchmarks/*`, `apps/*` and `examples/*` as
   * well as `packages/*`. Scanning only `packages/` let a real candidate —
   * `ca8cf2c8`, whose `examples/ai-workbench` still pinned
   * `@zeus-js/zeus@0.1.1-beta.20` while the rest of the tree moved to
   * `0.2.0-rc.0` — report `passed (rc, static)`.
   *
   * The stale pin then surfaced as an unresolvable install against the
   * registry, which names a package rather than the file that was stale.
   */
  it('finds pins outside packages/, in every workspace group', () => {
    const root = temporary('zeus-ui-groups-')
    for (const group of ['benchmarks', 'apps', 'examples']) {
      fs.mkdirSync(path.join(root, group, 'sample'), { recursive: true })
      fs.writeFileSync(
        path.join(root, group, 'sample/package.json'),
        `${JSON.stringify(
          {
            name: `@zeus-web/${group}-sample`,
            version: '0.2.0-rc.0',
            dependencies: { '@zeus-js/zeus': '0.1.1-beta.20' },
          },
          null,
          2,
        )}\n`,
      )
    }

    const pins = listCorePins(root)
    /*
     * `path.relative` returns the platform separator, so comparing against a
     * forward-slash literal passes on POSIX and fails on Windows. Normalise
     * before asserting — the production code reports whatever the platform
     * produces, and the test should not encode one of them.
     */
    const files = pins.map(pin => pin.file.replace(/\\/g, '/'))
    for (const group of ['benchmarks', 'apps', 'examples']) {
      expect(files).toContain(`${group}/sample/package.json`)
    }
  })

  it('fails a release whose stale pin is outside packages/', () => {
    const root = uiTree()
    fs.mkdirSync(path.join(root, 'examples/ai-workbench'), { recursive: true })
    fs.writeFileSync(
      path.join(root, 'examples/ai-workbench/package.json'),
      `${JSON.stringify(
        {
          name: '@zeus-web/example-ai-workbench',
          version: VERSION,
          dependencies: { '@zeus-js/zeus': '0.1.1-beta.20' },
        },
        null,
        2,
      )}\n`,
    )
    const result = evaluateStatic({
      uiRoot: root,
      uiVersion: VERSION,
      coreVersion: VERSION,
    })
    expect(result.ok).toBe(false)
    /* Accept either separator: the message carries the platform's path. */
    expect(result.errors.join(' ')).toMatch(/examples[\\/]ai-workbench/)
  })
})

/*
 * The pair for a bootstrap release.
 *
 * A bootstrap tag cannot name a UI commit and cannot move, so reading only the
 * tagged record would make every bootstrap release permanently unpairable.
 * The pair is recorded afterwards under `pair/v<version>`, and these cases are
 * the checks that make that record trustworthy rather than merely present.
 */
describe('bootstrap → pair', () => {
  const CORE_TAG_COMMIT = 'd'.repeat(40)
  const PAIR_COMMIT = 'e'.repeat(40)
  const UI = 'c'.repeat(40)

  function bootstrapRecord(): string {
    return `${JSON.stringify(
      {
        schema: CORE_PAIRING_SCHEMA,
        coreVersion: VERSION,
        uiCommit: null,
        uiVersion: VERSION,
        verifiedAt: '2026-11-17T00:00:00.000Z',
        bootstrap: true,
      },
      null,
      2,
    )}\n`
  }

  function attestation(overrides: Record<string, unknown> = {}): string {
    return `${JSON.stringify(
      {
        schema: 'zeus.pair-attestation/v1',
        releaseTag: `v${VERSION}`,
        coreCommit: CORE_TAG_COMMIT,
        coreVersion: VERSION,
        uiCommit: UI,
        uiVersion: VERSION,
        bootstrap: true,
        verifiedAt: '2026-11-17T00:00:00.000Z',
        ...overrides,
      },
      null,
      2,
    )}\n`
  }

  function bootstrapInput(
    overrides: Partial<OnlinePairingInput> = {},
  ): OnlinePairingInput {
    return {
      uiRoot: uiTree(),
      uiVersion: VERSION,
      coreVersion: VERSION,
      uiCommit: UI,
      resolveCoreTag: () => CORE_TAG_COMMIT,
      resolvePairTag: () => PAIR_COMMIT,
      readCoreFile: (_commit, file) => {
        /*
         * Both record directories, as the reader now tries them. The fixture
         * answers for either so the test is about the attestation, not the
         * path.
         */
        if (
          file.endsWith('meta/release/pairing/v0.2.0-rc.0.json') ||
          file.endsWith('release-pairing/v0.2.0-rc.0.json')
        ) {
          return bootstrapRecord()
        }
        if (file.includes('attestations')) return attestation()
        return undefined
      },
      ...overrides,
    }
  }

  it('passes when the attestation agrees with the release tag and the UI commit', () => {
    const result = evaluatePairing(bootstrapInput())
    expect(result.errors).toEqual([])
    expect(result.ok).toBe(true)
    expect(result.record?.uiCommit).toBe(UI)
  })

  it('fails when no pair attestation exists', () => {
    const result = evaluatePairing(
      bootstrapInput({ resolvePairTag: () => undefined }),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(
      /no pair\/v0\.2\.0-rc\.0 attestation/,
    )
  })

  /*
   * The failure the whole design turns on: an attestation naming a Core commit
   * other than the one the release tag points at. Accepting it would pair the
   * UI with a tree this version never published.
   */
  it('fails when the attestation names a different Core commit', () => {
    const result = evaluatePairing(
      bootstrapInput({
        readCoreFile: (_commit, file) =>
          /*
           * Match the record path exactly. `includes('release-pairing/v')`
           * also matches `meta/release/pairing/v…`, so the attestation path
           * would answer with the record and this test would assert nothing.
           */
          file.endsWith('pairing/v0.2.0-rc.0.json') &&
          file.includes('/pairing/')
            ? bootstrapRecord()
            : attestation({ coreCommit: 'f'.repeat(40) }),
      }),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/names Core commit/)
  })

  it('fails when the attestation names a different UI commit', () => {
    const result = evaluatePairing(
      bootstrapInput({
        readCoreFile: (_commit, file) =>
          file.endsWith('pairing/v0.2.0-rc.0.json') &&
          file.includes('/pairing/')
            ? bootstrapRecord()
            : attestation({ uiCommit: 'f'.repeat(40) }),
      }),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/names UI commit/)
  })

  it('fails when the attestation version differs', () => {
    const result = evaluatePairing(
      bootstrapInput({
        readCoreFile: (_commit, file) =>
          file.endsWith('pairing/v0.2.0-rc.0.json') &&
          file.includes('/pairing/')
            ? bootstrapRecord()
            : attestation({ uiVersion: '0.2.0-rc.1' }),
      }),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/uiVersion/)
  })

  it('fails when the attestation claims a paired release', () => {
    const result = evaluatePairing(
      bootstrapInput({
        readCoreFile: (_commit, file) =>
          file.endsWith('pairing/v0.2.0-rc.0.json') &&
          file.includes('/pairing/')
            ? bootstrapRecord()
            : attestation({ bootstrap: false }),
      }),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/must record bootstrap: true/)
  })

  it('fails when the pair tag has no attestation file', () => {
    const result = evaluatePairing(
      bootstrapInput({
        readCoreFile: (_commit, file) =>
          file.includes('release-pairing/v') ? bootstrapRecord() : undefined,
      }),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(
      /which has no release-pairing\/attestations/,
    )
  })

  it('fails when the attestation is not JSON', () => {
    const result = evaluatePairing(
      bootstrapInput({
        readCoreFile: (_commit, file) =>
          file.includes('release-pairing/v') ? bootstrapRecord() : '{not json',
      }),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/not valid JSON/)
  })

  it('fails when the attestation schema is unknown', () => {
    const result = evaluatePairing(
      bootstrapInput({
        readCoreFile: (_commit, file) =>
          file.endsWith('pairing/v0.2.0-rc.0.json') &&
          file.includes('/pairing/')
            ? bootstrapRecord()
            : attestation({ schema: 'other/v1' }),
      }),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/schema must be/)
  })

  /*
   * A record that is unpaired but does not declare it is ambiguous, and an
   * ambiguous record must not be read as either state.
   */
  it('refuses a null uiCommit that does not declare bootstrap', () => {
    const result = evaluatePairing(
      bootstrapInput({
        readCoreFile: (_commit, file) =>
          file.endsWith('pairing/v0.2.0-rc.0.json') &&
          file.includes('/pairing/')
            ? JSON.stringify({
                schema: CORE_PAIRING_SCHEMA,
                coreVersion: VERSION,
                uiCommit: null,
                uiVersion: VERSION,
                verifiedAt: '2026-11-17T00:00:00.000Z',
              })
            : attestation(),
      }),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/does not declare bootstrap/)
  })
})

/*
 * Pairing amendments: a published Core release whose tagged record names a UI
 * candidate that will never ship.
 *
 * Every case below supplies the amendment through `readCoreFile`, addressed by
 * the amendment tag, so the production path is what runs. The negative cases
 * are the point: an amendment is the weakest of the three pairing modes, and a
 * defect here would let any Core release be paired with any UI tree.
 */
/** The digest an amendment pins a record with: sha256 over the file's bytes. */
function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

/*
 * A guard against the failure this suite already had once: the amendment lookup
 * falls back to a real `gh api` call when no resolver is injected, so a test
 * that only exercises the direct path can block on the network. It timed out on
 * Windows and nowhere else, because that machine's `gh` waited instead of
 * failing fast.
 *
 * Every factory injects one. This asserts it, so a new case that builds its own
 * input is caught here rather than on a slow runner.
 */
describe('test inputs', () => {
  it('never reach the network for an amendment', () => {
    const result = evaluatePairing(
      onlineInput({ readCoreFile: () => taggedRecordForGuard() }),
    )
    /* The point is that this returned at all; a resolver reaching `gh` hangs. */
    expect(result.artifact?.commitMatchesDeclared).toBe(false)
  })
})

function taggedRecordForGuard(): string {
  return coreRecord({ uiCommit: 'a'.repeat(40) })
}

describe('pairing amendment', () => {
  const CORE_COMMIT = 'd'.repeat(40)
  const ORIGINAL_UI = 'a'.repeat(40)
  const REPLACEMENT_UI = 'b'.repeat(40)
  const REPLACEMENT_TREE = 'f'.repeat(40)
  const HEX64 = (seed: string) => seed.repeat(64).slice(0, 64)
  const AMENDMENT_TAG = `pair-amendment/v${VERSION}`
  const AMENDMENT_FILE = `meta/release/pairing/amendments/v${VERSION}.json`

  /** The record the published tag carries, naming the abandoned candidate. */
  function taggedRecord(uiCommit = ORIGINAL_UI): string {
    return coreRecord({ uiCommit })
  }

  /*
   * The bundle the amendment is accepted on.
   *
   * Built from real report shapes rather than five hex strings, because that is
   * what the verifier now reads: each report's own numbers decide its verdict,
   * and the bundle's digest is recomputed from the bytes. A fixture with fake
   * digests would exercise the format check and nothing else — which is exactly
   * the acceptance the old version gave.
   */
  const APPROVAL_COMMIT = 'e'.repeat(40)
  const LOCKFILE_DIGEST = HEX64('1')

  function report(_id: string, content: Record<string, unknown>): string {
    return `${JSON.stringify(content, null, 2)}\n`
  }

  function coreRegistryReport(): string {
    return report('core-registry-report', {
      schema: 'zeus.core-registry-verification/v1',
      version: VERSION,
      checked: 32,
      exactVersion: 32,
      rcTag: 32,
      platformBinaries: 7,
      prereleaseLatestCount: 16,
      integrityRecorded: 32,
      verifiedAt: '2026-11-28T00:00:00.000Z',
    })
  }

  function uiCandidateReport(): string {
    return report('ui-candidate-report', {
      schema: 'zeus.create-zeus-candidate/v2',
      sourceCommit: 'c'.repeat(40),
      registry: 'https://registry.npmjs.org',
      coreVersion: VERSION,
      uiVersion: VERSION,
      candidatePackages: { core: 33, ui: 2 },
      templates: [
        { template: 'basic-ts', pinMatch: true, passed: true },
        { template: 'admin-ts', pinMatch: true, passed: true },
      ],
      passed: true,
    })
  }

  function templateAcceptance(): string {
    return report('template-acceptance', {
      schema: 'zeus.template-acceptance/v1',
      version: VERSION,
      uiCommit: REPLACEMENT_UI,
      templates: 6,
      passed: 6,
      coreSource: 'registry',
      verifiedAt: '2026-11-28T00:00:00.000Z',
    })
  }

  function browserAcceptance(): string {
    return report('browser-acceptance', {
      schema: 'zeus.browser-acceptance/v1',
      version: VERSION,
      uiCommit: REPLACEMENT_UI,
      probes: 5,
      passed: 5,
      verifiedAt: '2026-11-28T00:00:00.000Z',
    })
  }

  function uiRegistryPreflight(): string {
    /*
     * The shape `check-publish-preflight.ts` actually writes: per-package
     * states plus the three buckets and an `ok` derived from `failed`. Not a
     * hand-rolled summary — the verifier judges what the producer emits.
     */
    return report('ui-registry-preflight', {
      schema: 'zeus-ui.publish-preflight/v1',
      version: VERSION,
      tag: 'rc',
      registry: 'https://registry.npmjs.org/',
      packages: [{ name: '@zeus-web/button', state: 'ABSENT' }],
      published: [],
      absent: Array.from(
        { length: 46 },
        (_, index) => `@zeus-web/pkg-${index}`,
      ),
      failed: [],
      ok: true,
    })
  }

  /** The five reports, keyed by the id the bundle uses. */
  function reports(): Record<string, string> {
    return {
      'core-registry-report': coreRegistryReport(),
      'ui-candidate-report': uiCandidateReport(),
      'template-acceptance': templateAcceptance(),
      'browser-acceptance': browserAcceptance(),
      'ui-registry-preflight': uiRegistryPreflight(),
    }
  }

  function bundle(overrides: Record<string, unknown> = {}): string {
    const entries = reports()
    return `${JSON.stringify(
      {
        schema: 'zeus.release-evidence-bundle/v1',
        version: VERSION,
        core: { version: VERSION, tag: `v${VERSION}`, commit: CORE_COMMIT },
        ui: {
          version: VERSION,
          commit: REPLACEMENT_UI,
          tree: REPLACEMENT_TREE,
          lockfileSha256: LOCKFILE_DIGEST,
        },
        reports: Object.entries(entries).map(([id, content]) => ({
          id,
          schema: (
            {
              'core-registry-report': 'zeus.core-registry-verification/v1',
              'ui-candidate-report': 'zeus.create-zeus-candidate/v2',
              'template-acceptance': 'zeus.template-acceptance/v1',
              'browser-acceptance': 'zeus.browser-acceptance/v1',
              'ui-registry-preflight': 'zeus-ui.publish-preflight/v1',
            } as Record<string, string>
          )[id],
          sha256: sha256(content),
          producer: {
            kind: 'workflow',
            repository: 'baicie/zeus',
            workflow: 'release.yml',
            runId: 46005757777,
            headSha: CORE_COMMIT,
          },
          sourceCommit:
            id === 'core-registry-report' ? CORE_COMMIT : REPLACEMENT_UI,
          verdict: 'PASS',
          content,
        })),
        ...overrides,
      },
      null,
      2,
    )}\n`
  }

  const BUNDLE_PATH = `meta/release/evidence/v${VERSION}/bundle.json`

  function amendment(
    overrides: Record<string, unknown> = {},
    bundleRaw = bundle(),
  ): string {
    return JSON.stringify({
      schema: 'zeus.pairing-amendment/v2',
      releaseTag: `v${VERSION}`,
      coreVersion: VERSION,
      coreCommit: CORE_COMMIT,
      uiVersion: VERSION,
      originalPairing: {
        uiCommit: ORIGINAL_UI,
        recordSha256: sha256(taggedRecord()),
      },
      replacement: {
        uiCommit: REPLACEMENT_UI,
        uiTree: REPLACEMENT_TREE,
        lockfileSha256: LOCKFILE_DIGEST,
      },
      authorization: {
        releasedBy: 'baicie',
        releasedAt: '2026-11-28T00:00:00.000Z',
        changeReference: 'baicie/zeus#420',
      },
      evidence: {
        bundleSha256: sha256(bundleRaw),
        bundlePath: BUNDLE_PATH,
        reports: Object.fromEntries(
          Object.entries(reports()).map(([id, content]) => [
            id,
            sha256(content),
          ]),
        ),
      },
      reason:
        'the original candidate was never published and its tree lacks the release fixes',
      verifiedAt: '2026-11-28T00:00:00.000Z',
      ...overrides,
    })
  }

  /** An input whose Core record names the abandoned candidate. */
  function amendedInput(
    overrides: Partial<OnlinePairingInput> = {},
    amendmentOverrides: Record<string, unknown> = {},
    bundleRaw?: string,
  ): OnlinePairingInput {
    const files: Record<string, string> = {
      [`meta/release/pairing/v${VERSION}.json`]: taggedRecord(),
      [AMENDMENT_FILE]: amendment(amendmentOverrides, bundleRaw),
      [BUNDLE_PATH]: bundleRaw ?? bundle(),
    }
    return {
      ...onlineInput({
        uiCommit: REPLACEMENT_UI,
        resolveCoreTag: () => CORE_COMMIT,
        resolvePairTag: (tag: string) =>
          tag === AMENDMENT_TAG ? APPROVAL_COMMIT : undefined,
        /*
         * The amendment and the tagged record live in different commits, but
         * the file names already distinguish them, so the commit is only used
         * to prove the caller asked for the right one.
         */
        readCoreFile: (commit: string, file: string) =>
          commit === CORE_COMMIT || commit === APPROVAL_COMMIT
            ? files[file]
            : undefined,
        verifyUiCandidate: (_repository: string, commit: string) =>
          commit.toLowerCase() === REPLACEMENT_UI
            ? {
                state: 'FOUND' as const,
                tree: REPLACEMENT_TREE,
                lockfileSha256: LOCKFILE_DIGEST,
              }
            : { state: 'MISSING' as const, message: 'no such commit' },
        ...overrides,
      }),
    }
  }

  it('accepts a valid amendment and reports how the pair was established', () => {
    const result = evaluatePairing(amendedInput())
    expect(result.errors).toEqual([])
    expect(result.ok).toBe(true)
    expect(result.amended?.tag).toBe(AMENDMENT_TAG)
    expect(result.amended?.replacement).toBe(REPLACEMENT_UI)
  })

  it('accepts a different release commit when no amendment exists', () => {
    /*
     * This is the artifact mode: the Core record names the staging candidate,
     * while the release is the final main commit. There is no amendment to
     * supersede the record, so the release tree and lockfile digest identify
     * the artifact that will be published.
     */
    const result = evaluatePairing(
      onlineInput({
        uiCommit: REPLACEMENT_UI,
        readCoreFile: (_commit: string, file: string) =>
          file.includes('amendments') ? undefined : taggedRecord(),
      }),
    )
    expect(result.errors).toEqual([])
    expect(result.ok).toBe(true)
    expect(result.artifact?.commitMatchesDeclared).toBe(false)
  })

  it('refuses an amendment whose coreCommit is another commit', () => {
    const result = evaluatePairing(
      amendedInput({}, { coreCommit: '9'.repeat(40) }),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/is not the commit v/)
  })

  it('refuses an amendment whose original record digest does not match', () => {
    const result = evaluatePairing(
      amendedInput(
        {},
        {
          originalPairing: { uiCommit: ORIGINAL_UI, recordSha256: HEX64('9') },
        },
      ),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/recordSha256/)
  })

  it('refuses an amendment whose original uiCommit contradicts the tag', () => {
    const result = evaluatePairing(
      amendedInput(
        {},
        {
          originalPairing: {
            uiCommit: '7'.repeat(40),
            recordSha256: sha256(taggedRecord()),
          },
        },
      ),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/originalPairing\.uiCommit/)
  })

  it('refuses an amendment that names a different replacement than the release', () => {
    const result = evaluatePairing(
      amendedInput(
        {},
        {
          replacement: {
            uiCommit: '8'.repeat(40),
            uiTree: REPLACEMENT_TREE,
            lockfileSha256: HEX64('1'),
          },
        },
      ),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/is not the commit being released/)
  })

  it('refuses an amendment whose uiTree does not match the commit', () => {
    const result = evaluatePairing(
      amendedInput(
        {},
        {
          replacement: {
            uiCommit: REPLACEMENT_UI,
            uiTree: 'a'.repeat(40),
            lockfileSha256: HEX64('1'),
          },
        },
      ),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/records uiTree/)
  })

  it('refuses an amendment whose lockfile digest does not match', () => {
    const result = evaluatePairing(
      amendedInput(
        {},
        {
          replacement: {
            uiCommit: REPLACEMENT_UI,
            uiTree: REPLACEMENT_TREE,
            lockfileSha256: HEX64('c'),
          },
        },
      ),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/lockfileSha256/)
  })

  it('refuses an amendment whose replacement cannot be read from the UI remote', () => {
    const result = evaluatePairing(
      amendedInput({
        verifyUiCandidate: () => ({
          state: 'MISSING' as const,
          message: 'no such commit',
        }),
      }),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/is not on the UI repository/)
  })

  /*
   * The fail-open this suite exists to keep closed.
   *
   * v1's reader compared the lockfile digest only when both sides had one, so
   * a candidate whose lockfile could not be fetched passed on the tree alone.
   * These four cases pin the replacement behaviour: missing, unreadable,
   * mismatched, and matching.
   */
  it('refuses when the candidate lockfile cannot be fetched', () => {
    const result = evaluatePairing(
      amendedInput({
        verifyUiCandidate: () => ({
          state: 'ERROR' as const,
          message: 'reading blob abc failed: HTTP 502',
        }),
      }),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(
      /could not be read from the UI repository: reading blob abc failed/,
    )
  })

  it('refuses when the candidate has no lockfile at all', () => {
    const result = evaluatePairing(
      amendedInput({
        verifyUiCandidate: () => ({
          state: 'MISSING' as const,
          message:
            'has no pnpm-lock.yaml; the amendment pins its digest, so there is nothing to compare',
        }),
      }),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/has no pnpm-lock\.yaml/)
  })

  it('refuses an amendment that omits the lockfile digest', () => {
    /*
     * Absent is not "skip the comparison" — it is a malformed amendment. The
     * validator requires the field, so the refusal happens before any
     * comparison could be silently skipped.
     */
    const result = evaluatePairing(
      amendedInput(
        {},
        {
          replacement: {
            uiCommit: REPLACEMENT_UI,
            uiTree: REPLACEMENT_TREE,
          },
        },
      ),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/replacement\.lockfileSha256/)
  })

  it('refuses an amendment with no reviewable authorization', () => {
    const result = evaluatePairing(
      amendedInput(
        {},
        {
          authorization: {
            releasedBy: '',
            releasedAt: 'not-a-timestamp',
            changeReference: '',
          },
        },
      ),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/authorization\.releasedBy/)
  })

  it('refuses an amendment missing any evidence report digest', () => {
    const result = evaluatePairing(
      amendedInput(
        {},
        {
          evidence: {
            bundleSha256: sha256(bundle()),
            bundlePath: BUNDLE_PATH,
            reports: {
              'core-registry-report': sha256(coreRegistryReport()),
              'ui-candidate-report': sha256(uiCandidateReport()),
              'template-acceptance': sha256(templateAcceptance()),
              'browser-acceptance': '',
              'ui-registry-preflight': sha256(uiRegistryPreflight()),
            },
          },
        },
      ),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/browser-acceptance/)
  })

  it('refuses a bundle whose digest the amendment does not pin', () => {
    const result = evaluatePairing(
      amendedInput(
        {},
        {
          evidence: {
            bundleSha256: HEX64('7'),
            bundlePath: BUNDLE_PATH,
            reports: Object.fromEntries(
              Object.entries(reports()).map(([id, content]) => [
                id,
                sha256(content),
              ]),
            ),
          },
        },
      ),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/evidence\.bundleSha256/)
  })

  it('refuses when the evidence bundle is not committed with the amendment', () => {
    const result = evaluatePairing(
      amendedInput({
        readCoreFile: (_commit: string, file: string) =>
          file.includes('bundle.json')
            ? undefined
            : file.includes('amendments')
              ? amendment()
              : taggedRecord(),
      }),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(
      /the amendment's evidence must be committed with it/,
    )
  })

  /*
   * A report that fails must fail the bundle even when the bundle says PASS.
   * The verdict is recomputed from the report's own numbers, so relabelling it
   * changes nothing — which is the difference between evidence and a claim.
   */
  it('refuses a bundle carrying a failed report', () => {
    const failed = report('browser-acceptance', {
      schema: 'zeus.browser-acceptance/v1',
      version: VERSION,
      uiCommit: REPLACEMENT_UI,
      probes: 5,
      passed: 4,
      verifiedAt: '2026-11-28T00:00:00.000Z',
    })
    const raw = bundle()
    const parsed = JSON.parse(raw) as {
      reports: Array<{ id: string; content: string; sha256: string }>
    }
    const entry = parsed.reports.find(item => item.id === 'browser-acceptance')!
    entry.content = failed
    entry.sha256 = sha256(failed)
    const patched = `${JSON.stringify(parsed, null, 2)}\n`

    const result = evaluatePairing(amendedInput({}, {}, patched))
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/passed is 4, expected 5/)
  })

  it('refuses an amendment whose replacement equals the original candidate', () => {
    /*
     * That is a direct pair wearing an amendment's name, and must not be
     * laundered through the weaker path. The release commit stays the
     * replacement so the mismatch branch is still the one under test.
     */
    const result = evaluatePairing(
      amendedInput(
        {
          verifyUiCandidate: () => ({
            state: 'FOUND' as const,
            tree: REPLACEMENT_TREE,
            lockfileSha256: HEX64('1'),
          }),
        },
        {
          replacement: {
            uiCommit: ORIGINAL_UI,
            uiTree: REPLACEMENT_TREE,
            lockfileSha256: HEX64('1'),
          },
        },
      ),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/direct pair, not an amendment/)
  })

  it('refuses an amendment tag whose tree has no amendment file', () => {
    const result = evaluatePairing(
      amendedInput({
        readCoreFile: (_commit: string, file: string) => {
          if (file.includes('amendments')) return undefined
          return taggedRecord()
        },
      }),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(
      /has no meta\/release\/pairing\/amendments/,
    )
  })

  it('refuses an amendment file that is not JSON', () => {
    const result = evaluatePairing(
      amendedInput({
        readCoreFile: (_commit: string, file: string) =>
          file.includes('amendments') ? '{oops' : taggedRecord(),
      }),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/is not valid JSON/)
  })

  it('refuses an amendment with the wrong schema', () => {
    const result = evaluatePairing(
      amendedInput({}, { schema: 'zeus.pairing-amendment/v1' }),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/schema must be/)
  })

  /*
   * The ordering that makes an amendment authoritative.
   *
   * v1 consulted the amendment only after noticing a commit mismatch, so the
   * original candidate kept a working direct path forever. These cases pin the
   * opposite: while an amendment is in force, the original is refused — even
   * when it is the commit the tagged record names, which is precisely the one
   * the old code would have accepted.
   */
  describe('an amendment supersedes the tagged candidate', () => {
    it('refuses the original candidate while an amendment is in force', () => {
      const result = evaluatePairing(amendedInput({ uiCommit: ORIGINAL_UI }))
      expect(result.ok).toBe(false)
      expect(result.errors.join(' ')).toMatch(
        /is amended: the candidate that ships is b{40}, so a{40} cannot be released/,
      )
    })

    it('accepts only the amendment replacement', () => {
      const good = evaluatePairing(amendedInput())
      expect(good.ok).toBe(true)

      const wrong = evaluatePairing(amendedInput({ uiCommit: '7'.repeat(40) }))
      expect(wrong.ok).toBe(false)
      expect(wrong.errors.join(' ')).toMatch(
        /is amended: the candidate that ships/,
      )
    })

    it('does not fall back to the original when the amendment is invalid', () => {
      /*
       * A corrupt amendment must not restore the pair it was written to
       * replace. Falling through here would make "delete a byte from the
       * amendment" a way to release the superseded candidate.
       */
      const result = evaluatePairing(
        amendedInput({ uiCommit: ORIGINAL_UI }, { coreCommit: '9'.repeat(40) }),
      )
      expect(result.ok).toBe(false)
      expect(result.errors.join(' ')).toMatch(/is not the commit v/)
    })

    it('does not fall back to the original when the lookup fails', () => {
      const result = evaluatePairing(
        amendedInput({
          uiCommit: ORIGINAL_UI,
          resolvePairTagLookup: () => ({
            state: 'ERROR' as const,
            message: 'HTTP 502 from api.github.com',
          }),
        }),
      )
      expect(result.ok).toBe(false)
      expect(result.errors.join(' ')).toMatch(
        /could not determine whether pair-amendment/,
      )
      /* And specifically not the direct-path answer, which would be a pass. */
      expect(result.errors.join(' ')).not.toMatch(/names UI commit/)
    })

    it('treats a lookup failure as a refusal even when the commits agree', () => {
      /*
       * The strongest form: the release is the tagged candidate, the pins
       * agree, everything offline passes — and the only unknown is whether an
       * amendment supersedes it. Unknown is not a pass.
       */
      const result = evaluatePairing(
        onlineInput({
          uiCommit: 'c'.repeat(40),
          resolvePairTagLookup: () => ({
            state: 'ERROR' as const,
            message: 'rate limited',
          }),
          readCoreFile: () => coreRecord({ uiCommit: 'c'.repeat(40) }),
        }),
      )
      expect(result.ok).toBe(false)
    })

    it('is absent, not failed, when the remote has no such tag', () => {
      /*
       * The other side of the same distinction: a 404 really does mean "no
       * amendment", and a direct pair must still work. Without this a release
       * could never be paired directly again.
       */
      const result = evaluatePairing(
        onlineInput({
          uiCommit: 'c'.repeat(40),
          resolvePairTagLookup: () => ({ state: 'ABSENT' as const }),
          readCoreFile: () => coreRecord({ uiCommit: 'c'.repeat(40) }),
        }),
      )
      expect(result.ok).toBe(true)
    })
  })
})

describe('candidate to final path comparison', () => {
  const CANDIDATE_COMMIT = '1'.repeat(40)
  const FINAL_COMMIT = '2'.repeat(40)
  const CANDIDATE_TREE = '3'.repeat(40)
  const FINAL_TREE = '4'.repeat(40)
  const LOCKFILE_DIGEST = 'a'.repeat(64)
  const provenance = {
    kind: 'registry-install' as const,
    registry: 'https://registry.npmjs.org/',
    command: 'pnpm install --no-frozen-lockfile',
    lockfileSha256: LOCKFILE_DIGEST,
  }
  const differentTrees = {
    candidate: { commit: CANDIDATE_COMMIT, tree: CANDIDATE_TREE },
    final: { commit: FINAL_COMMIT, tree: FINAL_TREE },
  }
  const lockfileOnlyChanges = [
    { status: 'modified' as const, path: 'pnpm-lock.yaml' },
  ]

  it('treats different commits with the same tree as equivalent', () => {
    const result = evaluateCandidateToFinal({
      candidate: { commit: CANDIDATE_COMMIT, tree: CANDIDATE_TREE },
      final: { commit: FINAL_COMMIT, tree: CANDIDATE_TREE },
    })
    expect(result.ok).toBe(true)
    expect(result.equivalentTree).toBe(true)
    expect(result.requiresReReview).toBe(false)
    expect(result.errors).toEqual([])
  })

  it('accepts a lockfile-only delta with explicit registry provenance', () => {
    const result = evaluateCandidateToFinal({
      ...differentTrees,
      changes: lockfileOnlyChanges,
      lockfileProvenance: provenance,
      finalLockfileSha256: LOCKFILE_DIGEST,
    })
    expect(result.ok).toBe(true)
    expect(result.equivalentTree).toBe(false)
    expect(result.lockfileOnly).toBe(true)
    expect(result.requiresReReview).toBe(false)
    expect(result.errors).toEqual([])
  })

  it('accepts a lockfile-only delta through an injected final-lockfile reader', () => {
    const result = evaluateCandidateToFinal({
      ...differentTrees,
      changes: lockfileOnlyChanges,
      lockfileProvenance: provenance,
      readFinalLockfileSha256: commit =>
        commit === FINAL_COMMIT ? LOCKFILE_DIGEST : undefined,
    })
    expect(result.ok).toBe(true)
    expect(result.lockfileOnly).toBe(true)
    expect(result.errors).toEqual([])
  })

  it('refuses a lockfile-only delta without provenance', () => {
    const result = evaluateCandidateToFinal({
      ...differentTrees,
      changes: lockfileOnlyChanges,
      finalLockfileSha256: LOCKFILE_DIGEST,
    })
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/registry-install provenance/)
  })

  it('refuses when the final lockfile digest is missing', () => {
    const result = evaluateCandidateToFinal({
      ...differentTrees,
      changes: lockfileOnlyChanges,
      lockfileProvenance: provenance,
    })
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/neither supplied nor readable/)
  })

  it('refuses when the provenance digest does not match the final lockfile', () => {
    const result = evaluateCandidateToFinal({
      ...differentTrees,
      changes: lockfileOnlyChanges,
      lockfileProvenance: provenance,
      finalLockfileSha256: 'b'.repeat(64),
    })
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(
      /!= final commit root pnpm-lock\.yaml/,
    )
  })

  it('refuses provenance without a claimed lockfile digest', () => {
    const result = evaluateCandidateToFinal({
      ...differentTrees,
      changes: lockfileOnlyChanges,
      lockfileProvenance: {
        ...provenance,
        lockfileSha256: undefined as never,
      },
      finalLockfileSha256: LOCKFILE_DIGEST,
    })
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/64-character sha256/)
  })

  it('refuses an untrusted or malicious registry by default', () => {
    const malicious: ReadonlyArray<readonly [string, RegExp]> = [
      ['https://evil.example/', /not a trusted registry/],
      ['https://registry.npmjs.org.evil.example/', /not a trusted registry/],
      [
        'https://registry.npmjs.org@evil.example/',
        /must not embed credentials/,
      ],
    ]
    for (const [registry, message] of malicious) {
      const result = evaluateCandidateToFinal({
        ...differentTrees,
        changes: lockfileOnlyChanges,
        lockfileProvenance: { ...provenance, registry },
        finalLockfileSha256: LOCKFILE_DIGEST,
      })
      expect(result.ok, registry).toBe(false)
      expect(result.errors.join(' ')).toMatch(message)
    }
  })

  it('accepts another registry only when it is explicitly allowlisted', () => {
    const otherRegistry = {
      ...provenance,
      registry: 'https://registry.example.com/',
    }
    const refused = evaluateCandidateToFinal({
      ...differentTrees,
      changes: lockfileOnlyChanges,
      lockfileProvenance: otherRegistry,
      finalLockfileSha256: LOCKFILE_DIGEST,
    })
    expect(refused.ok).toBe(false)
    expect(refused.errors.join(' ')).toMatch(/not a trusted registry/)

    const allowed = evaluateCandidateToFinal({
      ...differentTrees,
      changes: lockfileOnlyChanges,
      lockfileProvenance: otherRegistry,
      finalLockfileSha256: LOCKFILE_DIGEST,
      trustedRegistries: ['https://registry.example.com/'],
    })
    expect(allowed.ok).toBe(true)
    expect(allowed.lockfileOnly).toBe(true)
  })

  it('requires a command or generation method in provenance', () => {
    for (const command of [undefined, '', '   ']) {
      const result = evaluateCandidateToFinal({
        ...differentTrees,
        changes: lockfileOnlyChanges,
        lockfileProvenance: { ...provenance, command: command as never },
        finalLockfileSha256: LOCKFILE_DIGEST,
      })
      expect(result.ok).toBe(false)
      expect(result.errors.join(' ')).toMatch(/non-empty command/)
    }
  })

  it('fails closed when lockfile provenance is malformed or not a registry install', () => {
    const invalid: unknown[] = [
      { ...provenance, kind: 'workspace' },
      { ...provenance, kind: 'local' },
      { kind: 'registry-install' },
      { ...provenance, registry: '' },
      { ...provenance, registry: 'not a url' },
      { ...provenance, registry: 'http://registry.npmjs.org/' },
      { ...provenance, registry: 'https://localhost:4873/' },
      {
        ...provenance,
        registry: [
          'https://',
          'user',
          ':',
          'pass',
          '@',
          'registry.npmjs.org/',
        ].join(''),
      },
      'registry-install',
    ]
    for (const lockfileProvenance of invalid) {
      const result = evaluateCandidateToFinal({
        ...differentTrees,
        changes: lockfileOnlyChanges,
        lockfileProvenance: lockfileProvenance as never,
        finalLockfileSha256: LOCKFILE_DIGEST,
      })
      expect(result.ok, JSON.stringify(lockfileProvenance)).toBe(false)
      expect(result.errors.length).toBeGreaterThan(0)
    }
  })

  it('rejects source changes and requires re-review', () => {
    const result = evaluateCandidateToFinal({
      ...differentTrees,
      changes: [
        {
          status: 'modified',
          path: 'packages/primitives/button/src/index.ts',
        },
      ],
    })
    expect(result.ok).toBe(false)
    expect(result.requiresReReview).toBe(true)
    expect(result.rejectedPaths).toEqual([
      'packages/primitives/button/src/index.ts',
    ])
    expect(result.errors.join(' ')).toMatch(/re-review/)
  })

  it('rejects build configuration changes', () => {
    for (const changed of [
      'vite.config.ts',
      'rolldown.config.ts',
      'tsconfig.json',
      'pnpm-workspace.yaml',
      'scripts/release/config.ts',
    ]) {
      const result = evaluateCandidateToFinal({
        ...differentTrees,
        changes: [{ status: 'modified', path: changed }],
      })
      expect(result.ok, changed).toBe(false)
      expect(result.requiresReReview).toBe(true)
      expect(result.rejectedPaths).toEqual([changed])
      expect(result.errors.join(' ')).toMatch(/re-review/)
    }
  })

  it('rejects package.json dependency and lifecycle-script changes', () => {
    for (const changed of [
      'package.json',
      'packages/primitives/button/package.json',
    ]) {
      const result = evaluateCandidateToFinal({
        ...differentTrees,
        changes: [{ status: 'modified', path: changed }],
      })
      expect(result.ok, changed).toBe(false)
      expect(result.requiresReReview).toBe(true)
      expect(result.errors.join(' ')).toMatch(
        /dependency ranges or lifecycle scripts/,
      )
    }
  })

  it('rejects a lockfile delta mixed with source changes even with provenance', () => {
    const result = evaluateCandidateToFinal({
      ...differentTrees,
      changes: [
        { status: 'modified', path: 'pnpm-lock.yaml' },
        { status: 'modified', path: 'src/main.ts' },
      ],
      lockfileProvenance: provenance,
      finalLockfileSha256: LOCKFILE_DIGEST,
    })
    expect(result.ok).toBe(false)
    expect(result.lockfileOnly).toBe(false)
    expect(result.requiresReReview).toBe(true)
    expect(result.rejectedPaths).toEqual(['src/main.ts'])
  })

  it('rejects nested lockfiles and lockfile deletions', () => {
    const nested = evaluateCandidateToFinal({
      ...differentTrees,
      changes: [{ status: 'modified', path: 'examples/app/pnpm-lock.yaml' }],
      lockfileProvenance: provenance,
    })
    expect(nested.ok).toBe(false)
    expect(nested.errors.join(' ')).toMatch(/nested lockfile/)

    const deleted = evaluateCandidateToFinal({
      ...differentTrees,
      changes: [{ status: 'deleted', path: 'pnpm-lock.yaml' }],
      lockfileProvenance: provenance,
    })
    expect(deleted.ok).toBe(false)
    expect(deleted.errors.join(' ')).toMatch(/not an allowed modification/)
  })

  it('refuses a differing tree with no path-level diff', () => {
    const result = evaluateCandidateToFinal(differentTrees)
    expect(result.ok).toBe(false)
    expect(result.errors.join(' ')).toMatch(/no path-level diff/)
  })

  it('refuses contradictory or malformed diff input', () => {
    const sameTreeWithChanges = evaluateCandidateToFinal({
      candidate: { commit: CANDIDATE_COMMIT, tree: CANDIDATE_TREE },
      final: { commit: FINAL_COMMIT, tree: CANDIDATE_TREE },
      changes: [{ status: 'modified', path: 'src/main.ts' }],
    })
    expect(sameTreeWithChanges.ok).toBe(false)
    expect(sameTreeWithChanges.errors.join(' ')).toMatch(/contradictory/)

    const unknownStatus = evaluateCandidateToFinal({
      ...differentTrees,
      changes: [{ status: 'unknown-status', path: 'src/main.ts' } as never],
    })
    expect(unknownStatus.ok).toBe(false)

    const traversal = evaluateCandidateToFinal({
      ...differentTrees,
      changes: [{ status: 'modified', path: '../outside.ts' }],
    })
    expect(traversal.ok).toBe(false)
  })

  it(
    'reads path-level diffs from real git commits and applies the rule',
    { timeout: 120_000 },
    () => {
      const root = temporary('zeus-ui-candidate-final-')
      initRepo(root)
      fs.mkdirSync(path.join(root, 'packages/a/src'), { recursive: true })
      fs.writeFileSync(
        path.join(root, 'packages/a/src/index.ts'),
        'export const a = 1\n',
      )
      const candidateLockfile = 'lockfileVersion: 9.0\n'
      fs.writeFileSync(path.join(root, 'pnpm-lock.yaml'), candidateLockfile)
      git(root, ['add', '-A'])
      git(root, ['commit', '-qm', 'candidate'])
      const candidate = git(root, ['rev-parse', 'HEAD'])

      git(root, ['commit', '--allow-empty', '-qm', 'equivalent tree'])
      const equivalent = git(root, ['rev-parse', 'HEAD'])
      const sameTree = evaluateCandidateToFinalFromGit({
        uiRoot: root,
        candidateCommit: candidate,
        finalCommit: equivalent,
      })
      expect(sameTree.ok).toBe(true)
      expect(sameTree.equivalentTree).toBe(true)

      const finalLockfile = 'lockfileVersion: 9.0\n# registry install\n'
      fs.writeFileSync(path.join(root, 'pnpm-lock.yaml'), finalLockfile)
      const finalDigest = createHash('sha256')
        .update(finalLockfile)
        .digest('hex')
      const gitProvenance = {
        ...provenance,
        lockfileSha256: finalDigest,
      }
      git(root, ['add', 'pnpm-lock.yaml'])
      git(root, ['commit', '-qm', 'lockfile only'])
      const lockfileOnly = git(root, ['rev-parse', 'HEAD'])
      const noProvenance = evaluateCandidateToFinalFromGit({
        uiRoot: root,
        candidateCommit: candidate,
        finalCommit: lockfileOnly,
      })
      expect(noProvenance.ok).toBe(false)
      const wrongDigest = evaluateCandidateToFinalFromGit({
        uiRoot: root,
        candidateCommit: candidate,
        finalCommit: lockfileOnly,
        lockfileProvenance: provenance,
      })
      expect(wrongDigest.ok).toBe(false)
      expect(wrongDigest.errors.join(' ')).toMatch(
        /!= final commit root pnpm-lock\.yaml/,
      )
      const lockfileAllowed = evaluateCandidateToFinalFromGit({
        uiRoot: root,
        candidateCommit: candidate,
        finalCommit: lockfileOnly,
        lockfileProvenance: gitProvenance,
      })
      expect(lockfileAllowed.ok).toBe(true)
      expect(lockfileAllowed.lockfileOnly).toBe(true)

      fs.writeFileSync(
        path.join(root, 'packages/a/src/index.ts'),
        'export const a = 2\n',
      )
      git(root, ['add', '-A'])
      git(root, ['commit', '-qm', 'source change'])
      const sourceChanged = git(root, ['rev-parse', 'HEAD'])
      const rejected = evaluateCandidateToFinalFromGit({
        uiRoot: root,
        candidateCommit: candidate,
        finalCommit: sourceChanged,
        lockfileProvenance: gitProvenance,
      })
      expect(rejected.ok).toBe(false)
      expect(rejected.requiresReReview).toBe(true)
      expect(rejected.rejectedPaths).toEqual(['packages/a/src/index.ts'])

      git(root, ['mv', 'packages/a/src/index.ts', 'packages/a/src/main.ts'])
      git(root, ['commit', '-qm', 'rename source'])
      const renamed = git(root, ['rev-parse', 'HEAD'])
      const renameResult = evaluateCandidateToFinalFromGit({
        uiRoot: root,
        candidateCommit: sourceChanged,
        finalCommit: renamed,
      })
      expect(renameResult.ok).toBe(false)
      expect(renameResult.requiresReReview).toBe(true)
      expect(renameResult.rejectedPaths).toEqual(['packages/a/src/main.ts'])
      expect(renameResult.errors.join(' ')).toMatch(
        /from packages\/a\/src\/index\.ts/,
      )

      const missing = evaluateCandidateToFinalFromGit({
        uiRoot: root,
        candidateCommit: 'f'.repeat(40),
        finalCommit: equivalent,
      })
      expect(missing.ok).toBe(false)
      expect(missing.errors.join(' ')).toMatch(/could not compare/)
    },
  )
})

describe('candidate to final CLI', () => {
  function capture(argv: string[]): {
    readonly exitCode: number
    readonly stdout: string
    readonly stderr: string
  } {
    const stdout: string[] = []
    const stderr: string[] = []
    const exitCode = runCli(argv, {
      stdout: line => stdout.push(line),
      stderr: line => stderr.push(line),
    })
    return {
      exitCode,
      stdout: stdout.join('\n'),
      stderr: stderr.join('\n'),
    }
  }

  it(
    'parses candidate-final flags, writes the report and returns exit codes',
    { timeout: 120_000 },
    () => {
      const root = temporary('zeus-ui-candidate-final-cli-')
      initRepo(root)
      fs.mkdirSync(path.join(root, 'packages/a/src'), { recursive: true })
      fs.writeFileSync(
        path.join(root, 'packages/a/src/index.ts'),
        'export const a = 1\n',
      )
      fs.writeFileSync(
        path.join(root, 'pnpm-lock.yaml'),
        'lockfileVersion: 9.0\n',
      )
      git(root, ['add', '-A'])
      git(root, ['commit', '-qm', 'candidate'])
      const candidate = git(root, ['rev-parse', 'HEAD'])

      const finalLockfile = 'lockfileVersion: 9.0\n# registry install\n'
      fs.writeFileSync(path.join(root, 'pnpm-lock.yaml'), finalLockfile)
      git(root, ['add', 'pnpm-lock.yaml'])
      git(root, ['commit', '-qm', 'lockfile only'])
      const finalLockfileCommit = git(root, ['rev-parse', 'HEAD'])
      const digest = createHash('sha256').update(finalLockfile).digest('hex')
      const provenance = {
        kind: 'registry-install',
        registry: 'https://registry.npmjs.org/',
        command: 'pnpm install --no-frozen-lockfile',
        lockfileSha256: digest,
      }
      const provenanceJson = JSON.stringify(provenance)

      const partial = capture([
        '--candidate-commit',
        candidate,
        '--ui-root',
        root,
      ])
      expect(partial.exitCode).toBe(2)
      expect(partial.stderr).toMatch(/must be provided together/)

      const badJson = capture([
        '--candidate-commit',
        candidate,
        '--final-commit',
        finalLockfileCommit,
        '--lockfile-provenance',
        '{bad',
        '--ui-root',
        root,
      ])
      expect(badJson.exitCode).toBe(2)
      expect(badJson.stderr).toMatch(/valid JSON/)

      const missingDiff = capture([
        '--candidate-commit',
        candidate,
        '--final-commit',
        'f'.repeat(40),
        '--ui-root',
        root,
      ])
      expect(missingDiff.exitCode).toBe(1)

      const noProvenance = capture([
        '--candidate-commit',
        candidate,
        '--final-commit',
        finalLockfileCommit,
        '--ui-root',
        root,
      ])
      expect(noProvenance.exitCode).toBe(1)
      expect(noProvenance.stderr).toMatch(/registry-install provenance/)

      const malicious = capture([
        '--candidate-commit',
        candidate,
        '--final-commit',
        finalLockfileCommit,
        '--ui-root',
        root,
        '--lockfile-provenance',
        JSON.stringify({ ...provenance, registry: 'https://evil.example/' }),
      ])
      expect(malicious.exitCode).toBe(1)
      expect(malicious.stderr).toMatch(/not a trusted registry/)

      const internalProvenance = JSON.stringify({
        ...provenance,
        registry: 'https://registry.example.com/',
      })
      const internalRefused = capture([
        '--candidate-commit',
        candidate,
        '--final-commit',
        finalLockfileCommit,
        '--ui-root',
        root,
        '--lockfile-provenance',
        internalProvenance,
      ])
      expect(internalRefused.exitCode).toBe(1)
      expect(internalRefused.stderr).toMatch(/not a trusted registry/)

      const internalAllowed = capture([
        '--candidate-commit',
        candidate,
        '--final-commit',
        finalLockfileCommit,
        '--ui-root',
        root,
        '--lockfile-provenance',
        internalProvenance,
        '--trusted-registry',
        'https://registry.example.com/',
      ])
      expect(internalAllowed.exitCode).toBe(0)

      const out = path.join(root, 'temp/candidate-final.json')
      const ok = capture([
        '--candidate-commit',
        candidate,
        '--final-commit',
        finalLockfileCommit,
        '--lockfile-provenance',
        provenanceJson,
        '--version',
        '0.0.0-test',
        '--out',
        out,
        '--ui-root',
        root,
      ])
      expect(ok.exitCode).toBe(0)
      expect(ok.stdout).toMatch(/passed \(root pnpm-lock\.yaml only/)
      const report = JSON.parse(fs.readFileSync(out, 'utf8')) as Record<
        string,
        unknown
      >
      expect(report.schema).toBe('zeus.ui-candidate-final-report/v1')
      expect(report.mode).toBe('candidate-final')
      expect(report.ok).toBe(true)
      expect(report.version).toBe('0.0.0-test')
      expect(report.lockfileOnly).toBe(true)
      expect(report.candidateCommit).toBe(candidate)

      fs.writeFileSync(
        path.join(root, 'packages/a/src/index.ts'),
        'export const a = 2\n',
      )
      git(root, ['add', '-A'])
      git(root, ['commit', '-qm', 'source change'])
      const sourceCommit = git(root, ['rev-parse', 'HEAD'])
      const rejectedOut = path.join(root, 'temp/candidate-final-rejected.json')
      const rejected = capture([
        '--candidate-commit',
        candidate,
        '--final-commit',
        sourceCommit,
        '--lockfile-provenance',
        provenanceJson,
        '--out',
        rejectedOut,
        '--ui-root',
        root,
      ])
      expect(rejected.exitCode).toBe(1)
      expect(rejected.stderr).toMatch(/re-review/)
      const rejectedReport = JSON.parse(
        fs.readFileSync(rejectedOut, 'utf8'),
      ) as Record<string, unknown>
      expect(rejectedReport.ok).toBe(false)
      expect(rejectedReport.requiresReReview).toBe(true)
      expect(rejectedReport.rejectedPaths).toContain('packages/a/src/index.ts')
    },
  )
})
