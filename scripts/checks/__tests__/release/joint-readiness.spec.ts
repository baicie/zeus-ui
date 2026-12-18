import type { JointReadinessInput } from '../../release/joint-readiness'

import { createHash } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'
import {
  readEcosystemEvidenceIndex,
  verifyEcosystemEvidenceIndex,
} from '../../release/evidence-index'
import {
  evaluateEcosystemEvidence,
  evaluateEcosystemEvidenceFromIndex,
  evaluateJointReadiness,
  evaluateJointReportEvidence,
  evaluateReviewGateEvidence,
  readReviewGateEvidence,
} from '../../release/joint-readiness'

const pass = (evidence: string) => ({ status: 'pass' as const, evidence })

const products = [
  {
    id: 'webc-studio',
    localEvidence: pass('Playground editor local evidence passed'),
    onlineUrl: 'https://a.test',
  },
  {
    id: 'native-lab',
    localEvidence: pass('Playground editor local evidence passed'),
    onlineUrl: 'https://b.test',
  },
  {
    id: 'admin',
    localEvidence: pass('Admin report passed for current HEAD'),
    onlineUrl: 'https://c.test',
  },
  {
    id: 'ai-workbench',
    localEvidence: pass('AI Workbench report passed for current HEAD'),
    onlineUrl: 'https://d.test',
  },
] as const

const ready: JointReadinessInput = {
  coreVersion: '0.2.0',
  uiVersion: '0.2.0',
  coreCommit: 'core123',
  uiCommit: 'ui456',
  cleanWorktrees: true,
  zeusAlignment: true,
  aiPack: true,
  aiWorkbench: pass('AI Workbench report passed for current HEAD'),
  dataGridFramework: pass('DataGrid framework report passed for current HEAD'),
  manualA11y: pass('VoiceOver/NVDA acceptance recorded'),
  crossPlatform: pass('Windows/Linux matrix recorded'),
  releaseApproved: pass('joint release approval recorded'),
  products,
}

describe('evaluateJointReadiness', () => {
  it('accepts a complete joint matrix', () => {
    const report = evaluateJointReadiness(ready)

    expect(report.decision).toBe('READY_FOR_JOINT_RELEASE_REVIEW')
    expect(report.blockers).toEqual([])
    expect(report.core).toEqual({ version: '0.2.0', commit: 'core123' })
  })

  it('keeps online URLs and approval as hard blockers', () => {
    const report = evaluateJointReadiness({
      ...ready,
      cleanWorktrees: false,
      releaseApproved: {
        status: 'not_run',
        evidence: 'joint release approval not granted',
      },
      products: products.map(product => ({
        ...product,
        onlineUrl: product.id === 'admin' ? undefined : product.onlineUrl,
      })),
    })

    expect(report.decision).toBe('NOT_READY')
    expect(report.blockers).toEqual([
      'clean-worktrees: uncommitted changes exist',
      'release-approval: joint release approval not granted',
      'product:admin:online: online URL missing',
    ])
  })

  it('reports an AI Workbench failure and a missing product', () => {
    const report = evaluateJointReadiness({
      ...ready,
      aiWorkbench: {
        status: 'fail',
        evidence: 'AI Workbench report is bound to old-commit, expected ui456',
      },
      products: products.filter(product => product.id !== 'native-lab'),
    })

    expect(report.blockers).toEqual([
      'ai-workbench: AI Workbench report is bound to old-commit, expected ui456',
      'product:native-lab:present: product is absent from the joint matrix',
    ])
  })

  it('rejects non-HTTPS and duplicate online URLs', () => {
    const report = evaluateJointReadiness({
      ...ready,
      products: products.map(product => ({
        ...product,
        onlineUrl:
          product.id === 'webc-studio'
            ? 'https://a.test/'
            : product.id === 'native-lab'
              ? 'https://a.test/'
              : product.id === 'admin'
                ? 'http://admin.test'
                : product.onlineUrl,
      })),
    })

    expect(report.blockers).toEqual([
      'product:native-lab:online: online URL duplicates webc-studio',
      'product:admin:online: online URL must be an HTTPS URL without credentials',
    ])
  })
})

describe('evaluateJointReportEvidence', () => {
  it('requires the report to be bound to the current HEAD', () => {
    expect(
      evaluateJointReportEvidence(
        {
          sourceCommit: 'old-commit',
          results: [{ status: 'passed' }],
        },
        'AI Workbench',
        'ui456',
      ),
    ).toEqual({
      status: 'fail',
      evidence: 'AI Workbench report is bound to old-commit, expected ui456',
    })

    expect(
      evaluateJointReportEvidence(
        { results: [{ status: 'passed' }] },
        'AI Workbench',
        'ui456',
      ),
    ).toEqual({
      status: 'fail',
      evidence: 'AI Workbench report is missing sourceCommit',
    })
  })

  it('accepts a passing report with the current commit', () => {
    expect(
      evaluateJointReportEvidence(
        {
          sourceCommit: 'ui456',
          results: [{ status: 'passed' }],
        },
        'AI Workbench',
        'ui456',
      ),
    ).toEqual({
      status: 'pass',
      evidence: 'AI Workbench report passed for current HEAD',
    })
  })
})

const CORE_COMMIT = 'a'.repeat(40)
const UI_COMMIT = 'b'.repeat(40)
const UI_CANDIDATE = 'c'.repeat(40)
const ECO_COMMIT = 'd'.repeat(40)
const CLI_COMMIT = 'e'.repeat(40)
const OTHER_COMMIT = 'f'.repeat(40)
const REPORT_TIME = '2026-12-07T11:00:00.000Z'
const NOW = Date.parse('2026-12-07T12:00:00.000Z')

const tempRoots: string[] = []

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function workspace(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'zeus-joint-readiness-'))
  tempRoots.push(root)
  return root
}

function sha(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function writeFixture(root: string, relative: string, content: string): void {
  const file = path.join(root, relative)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, content)
}

function baseIndex(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    schema: 'zeus.release-evidence-index/v1',
    stage: 'candidate',
    core: {
      version: '0.2.0',
      repository: 'zeus',
      commit: CORE_COMMIT,
      treeSha256: sha('core-tree'),
      lockfileSha256: sha('core-lock'),
    },
    ui: {
      version: '0.2.0',
      repository: 'zeus-ui',
      commit: UI_COMMIT,
      candidateCommit: UI_CANDIDATE,
      treeSha256: sha('ui-tree'),
      lockfileSha256: sha('ui-lock'),
    },
    ecosystem: {
      commit: ECO_COMMIT,
      lockfileSha256: sha('ecosystem-lock'),
    },
    cli: {
      version: '0.2.0',
      commit: CLI_COMMIT,
      packageSha256: sha('cli-package'),
      published: false,
    },
    artifacts: [],
    reports: [],
    ...overrides,
  }
}

function reportEntry(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    type: 'acceptance',
    product: 'admin',
    sourceRepo: 'zeus-ecosystem',
    commit: ECO_COMMIT,
    workflow: 'ci',
    runId: 1,
    attempt: 1,
    path: 'reports/admin.json',
    sha256: sha('admin-report'),
    generatedAt: REPORT_TIME,
    status: 'pass',
    ...overrides,
  }
}

function productReportEntries(
  root: string,
  ids: readonly string[],
): Record<string, unknown>[] {
  return ids.map((id, index) => {
    const relative = `reports/${id}.json`
    const content = JSON.stringify({
      type: 'acceptance',
      product: id,
      sourceRepo: 'zeus-ecosystem',
      conclusion: 'success',
      commit: ECO_COMMIT,
      workflow: 'ci',
      generatedAt: REPORT_TIME,
      runId: index + 1,
      attempt: 1,
    })
    writeFixture(root, relative, content)
    return reportEntry({
      product: id,
      path: relative,
      runId: index + 1,
      sha256: sha(content),
    })
  })
}

describe('ecosystem evidence index integration', () => {
  it('accepts a valid index and maps all product evidence to pass', () => {
    const root = workspace()
    const reports = productReportEntries(root, [
      'webc-studio',
      'native-lab',
      'admin',
      'ai-workbench',
    ])
    const indexPath = path.join(root, 'temp/release/evidence-index.json')
    writeFixture(
      root,
      'temp/release/evidence-index.json',
      JSON.stringify(baseIndex({ reports })),
    )

    const result = readEcosystemEvidenceIndex({
      evidenceIndexPath: indexPath,
      ecosystemRoot: root,
      now: NOW,
      expectedCoreCommit: CORE_COMMIT,
      expectedUiCommit: UI_CANDIDATE,
    })

    expect(result.status).toBe('pass')
    expect(result.integrityOk).toBe(true)
    expect(result.digestVerified).toBe(true)
    expect(result.problems).toEqual([])
    expect(result.reports).toHaveLength(4)

    const evidence = evaluateEcosystemEvidence(result)
    expect(evidence.evidenceIndex.status).toBe('pass')
    for (const id of [
      'webc-studio',
      'native-lab',
      'admin',
      'ai-workbench',
    ] as const) {
      expect(evidence.products[id].status).toBe('pass')
    }
  })

  it('reports a missing index and a missing product report as not_run', () => {
    const root = workspace()
    const missing = readEcosystemEvidenceIndex({
      evidenceIndexPath: path.join(root, 'temp/release/evidence-index.json'),
      ecosystemRoot: root,
      now: NOW,
    })

    expect(missing.status).toBe('not_run')
    expect(missing.reports).toEqual([])
    expect(missing.problems.join(';')).toMatch(/missing/)

    const missingEvidence = evaluateEcosystemEvidence(missing)
    expect(missingEvidence.evidenceIndex.status).toBe('not_run')
    expect(missingEvidence.products.admin.status).toBe('not_run')

    const reports = productReportEntries(root, [
      'webc-studio',
      'native-lab',
      'ai-workbench',
    ])
    writeFixture(
      root,
      'temp/release/evidence-index.json',
      JSON.stringify(baseIndex({ reports })),
    )
    const partial = readEcosystemEvidenceIndex({
      evidenceIndexPath: path.join(root, 'temp/release/evidence-index.json'),
      ecosystemRoot: root,
      now: NOW,
    })
    expect(partial.status).toBe('pass')

    const partialEvidence = evaluateEcosystemEvidence(partial)
    expect(partialEvidence.products.admin.status).toBe('not_run')
    expect(partialEvidence.products.admin.evidence).toContain(
      'no ecosystem evidence report for admin',
    )
    expect(partialEvidence.evidenceIndex.status).toBe('not_run')

    const joint = evaluateJointReadiness({
      ...ready,
      evidenceIndex: partialEvidence.evidenceIndex,
      products: products.map(product => ({
        ...product,
        localEvidence: partialEvidence.products[product.id],
      })),
    })
    expect(joint.decision).toBe('NOT_READY')
    expect(joint.blockers).toContain(
      'product:admin:local: no ecosystem evidence report for admin',
    )
  })

  it('marks a missing report entry as not_run', () => {
    const root = workspace()
    const index = baseIndex({
      reports: [
        reportEntry({
          product: 'admin',
          path: null,
          sha256: null,
          commit: null,
          workflow: null,
          runId: null,
          attempt: null,
          generatedAt: null,
          status: 'not_run',
          problems: ['no report was submitted for acceptance/admin'],
        }),
      ],
    })
    const evidence = evaluateEcosystemEvidenceFromIndex(index, {
      root,
      now: NOW,
    })
    expect(evidence.products.admin.status).toBe('not_run')
    expect(evidence.products.admin.evidence).toContain('not_run')
    expect(evidence.evidenceIndex.status).toBe('not_run')
  })

  it('rejects tampered report digests and expired reports', () => {
    const root = workspace()
    const content = JSON.stringify({
      conclusion: 'success',
      commit: ECO_COMMIT,
      generatedAt: REPORT_TIME,
    })
    const indexPath = path.join(root, 'temp/release/evidence-index.json')
    writeFixture(root, 'reports/admin.json', content)
    writeFixture(
      root,
      'temp/release/evidence-index.json',
      JSON.stringify(
        baseIndex({
          reports: [reportEntry({ sha256: sha(content) })],
        }),
      ),
    )
    writeFixture(root, 'reports/admin.json', `${content} tampered`)

    const tampered = readEcosystemEvidenceIndex({
      evidenceIndexPath: indexPath,
      ecosystemRoot: root,
      now: NOW,
    })
    expect(tampered.status).toBe('fail')
    expect(tampered.integrityOk).toBe(false)
    expect(tampered.problems.join(';')).toMatch(/digest/)
    const tamperedEvidence = evaluateEcosystemEvidence(tampered)
    expect(tamperedEvidence.products.admin.status).toBe('fail')
    expect(tamperedEvidence.evidenceIndex.status).toBe('fail')

    writeFixture(root, 'reports/admin.json', content)
    writeFixture(
      root,
      'temp/release/evidence-index.json',
      JSON.stringify(
        baseIndex({
          reports: [
            reportEntry({
              sha256: sha(content),
              generatedAt: '2026-11-01T00:00:00.000Z',
            }),
          ],
        }),
      ),
    )
    const expired = readEcosystemEvidenceIndex({
      evidenceIndexPath: indexPath,
      ecosystemRoot: root,
      now: NOW,
    })
    expect(expired.status).toBe('fail')
    expect(expired.problems.join(';')).toMatch(/expired/)
  })

  it('rejects cross-commit and unknown-source reports', () => {
    const root = workspace()
    const content = '{}'
    writeFixture(root, 'reports/admin.json', content)

    const wrongEcosystem = verifyEcosystemEvidenceIndex(
      baseIndex({
        reports: [reportEntry({ commit: OTHER_COMMIT, sha256: sha(content) })],
      }),
      { root, now: NOW },
    )
    expect(wrongEcosystem.ok).toBe(false)
    expect(wrongEcosystem.problems.join(';')).toMatch(
      /does not match the ecosystem commit/,
    )

    const wrongUi = verifyEcosystemEvidenceIndex(
      baseIndex({
        reports: [
          reportEntry({
            sourceRepo: 'zeus-ui',
            commit: UI_COMMIT,
            sha256: sha(content),
          }),
        ],
      }),
      { root, now: NOW },
    )
    expect(wrongUi.ok).toBe(false)
    expect(wrongUi.problems.join(';')).toMatch(/does not match the ui commit/)

    const unknownSource = verifyEcosystemEvidenceIndex(
      baseIndex({
        reports: [
          reportEntry({
            sourceRepo: 'some-other-repo',
            sha256: sha(content),
          }),
        ],
      }),
      { root, now: NOW },
    )
    expect(unknownSource.ok).toBe(false)
    expect(unknownSource.problems.join(';')).toMatch(
      /does not name a known source repository/,
    )

    const wrongCheckout = verifyEcosystemEvidenceIndex(baseIndex(), {
      root,
      now: NOW,
      expectedCoreCommit: OTHER_COMMIT,
    })
    expect(wrongCheckout.ok).toBe(false)
    expect(wrongCheckout.problems.join(';')).toMatch(/checked-out core commit/)
  })

  it('does not let an older success cover a newer failure', () => {
    const root = workspace()
    const oldContent = '{"attempt":1}'
    writeFixture(root, 'reports/old.json', oldContent)
    writeFixture(root, 'reports/new.json', '{"attempt":2}')

    const oldPass = reportEntry({
      runId: 10,
      attempt: 1,
      path: 'reports/old.json',
      sha256: sha(oldContent),
      status: 'pass',
    })
    const newerFailure = reportEntry({
      runId: 10,
      attempt: 2,
      path: 'reports/new.json',
      sha256: null,
      status: 'fail',
      problems: ['conclusion is failure'],
    })

    const byAttempt = verifyEcosystemEvidenceIndex(
      baseIndex({ reports: [oldPass, newerFailure] }),
      { root, now: NOW },
    )
    expect(byAttempt.ok).toBe(true)
    expect(byAttempt.reports).toHaveLength(1)
    expect(byAttempt.reports[0]?.status).toBe('fail')
    expect(byAttempt.reports[0]?.attempt).toBe(2)
    expect(byAttempt.reports[0]?.problems.join(';')).toMatch(
      /conclusion is failure/,
    )

    const byRunId = verifyEcosystemEvidenceIndex(
      baseIndex({
        reports: [
          reportEntry({
            runId: 10,
            attempt: 1,
            sha256: sha(oldContent),
          }),
          reportEntry({
            runId: 11,
            attempt: 1,
            path: 'reports/new.json',
            sha256: null,
            status: 'fail',
            problems: ['new run failed'],
          }),
        ],
      }),
      { root, now: NOW },
    )
    expect(byRunId.reports[0]?.status).toBe('fail')
    expect(byRunId.reports[0]?.runId).toBe(11)

    const mapped = evaluateEcosystemEvidenceFromIndex(
      baseIndex({ reports: [oldPass, newerFailure] }),
      { root, now: NOW },
    )
    expect(mapped.products.admin.status).toBe('fail')
    expect(mapped.products.admin.evidence).toContain('conclusion is failure')
    expect(mapped.evidenceIndex.status).toBe('fail')
  })

  it('rejects path escapes and absolute paths before reading files', () => {
    const root = workspace()
    let readCalls = 0
    const readFile = (): string => {
      readCalls += 1
      return '{}'
    }

    for (const badPath of [
      '../escape.json',
      '/etc/passwd',
      'reports/../../escape.json',
      'C:\\secret\\report.json',
    ]) {
      const verified = verifyEcosystemEvidenceIndex(
        baseIndex({ reports: [reportEntry({ path: badPath })] }),
        { root, now: NOW, readFile },
      )
      expect(verified.ok).toBe(false)
      expect(verified.problems.join(';')).toMatch(/escapes the root|absolute/)
    }
    expect(readCalls).toBe(0)
  })

  it('rejects invalid schema, stage and missing required fields', () => {
    const root = workspace()
    const wrongSchema = verifyEcosystemEvidenceIndex(
      { ...baseIndex(), schema: 'zeus.release-evidence-index/v2' },
      { root, now: NOW },
    )
    expect(wrongSchema.ok).toBe(false)
    expect(wrongSchema.problems.join(';')).toMatch(/schema/)

    const wrongStage = verifyEcosystemEvidenceIndex(
      { ...baseIndex(), stage: 'nightly' },
      { root, now: NOW },
    )
    expect(wrongStage.ok).toBe(false)
    expect(wrongStage.problems.join(';')).toMatch(/stage/)

    const shortCommit = verifyEcosystemEvidenceIndex(
      baseIndex({
        core: {
          version: '0.2.0',
          repository: 'zeus',
          commit: 'abc1234',
          treeSha256: sha('core-tree'),
          lockfileSha256: sha('core-lock'),
        },
      }),
      { root, now: NOW },
    )
    expect(shortCommit.ok).toBe(false)
    expect(shortCommit.problems.join(';')).toMatch(/core\.commit/)

    const missingReports = verifyEcosystemEvidenceIndex(
      { ...baseIndex(), reports: undefined },
      { root, now: NOW },
    )
    expect(missingReports.ok).toBe(false)
    expect(missingReports.problems.join(';')).toMatch(
      /reports must be an array/,
    )
  })

  it('maps a failing report status to a blocking product failure', () => {
    const root = workspace()
    writeFixture(root, 'reports/ai-workbench.json', '{}')
    const mapped = evaluateEcosystemEvidenceFromIndex(
      baseIndex({
        reports: [
          reportEntry({
            type: 'browser-e2e',
            product: 'ai-workbench',
            path: 'reports/ai-workbench.json',
            sha256: null,
            status: 'fail',
            problems: ['2 browser tests failed'],
          }),
        ],
      }),
      { root, now: NOW },
    )

    expect(mapped.products['ai-workbench'].status).toBe('fail')
    expect(mapped.products['ai-workbench'].evidence).toContain(
      '2 browser tests failed',
    )
    expect(mapped.evidenceIndex.status).toBe('fail')

    const joint = evaluateJointReadiness({
      ...ready,
      aiWorkbench: mapped.products['ai-workbench'],
      evidenceIndex: mapped.evidenceIndex,
      products: products.map(product => ({
        ...product,
        localEvidence:
          product.id === 'ai-workbench'
            ? mapped.products['ai-workbench']
            : product.localEvidence,
      })),
    })
    expect(joint.decision).toBe('NOT_READY')
    expect(
      joint.blockers.some(blocker =>
        blocker.startsWith('product:ai-workbench:local: '),
      ),
    ).toBe(true)
  })
})

function reportDocument(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    type: 'acceptance',
    product: 'admin',
    sourceRepo: 'zeus-ecosystem',
    workflow: 'ci',
    runId: 1,
    attempt: 1,
    conclusion: 'success',
    commit: ECO_COMMIT,
    generatedAt: REPORT_TIME,
    ...overrides,
  })
}

function coreIdentity(repository: string): Record<string, unknown> {
  return {
    version: '0.2.0',
    repository,
    commit: CORE_COMMIT,
    treeSha256: sha('core-tree'),
    lockfileSha256: sha('core-lock'),
  }
}

describe('strict evidence fail-closed rules', () => {
  it('fails closed when the evidence root is missing or unreadable', () => {
    const root = workspace()
    const content = reportDocument()
    writeFixture(root, 'reports/admin.json', content)
    const index = baseIndex({
      reports: [reportEntry({ sha256: sha(content) })],
    })
    const indexPath = path.join(root, 'temp/release/evidence-index.json')
    writeFixture(
      root,
      'temp/release/evidence-index.json',
      JSON.stringify(index),
    )

    const noRootVerify = verifyEcosystemEvidenceIndex(index, { now: NOW })
    expect(noRootVerify.ok).toBe(false)
    expect(noRootVerify.digestVerified).toBe(false)
    expect(noRootVerify.problems.join(';')).toMatch(
      /root is missing or unreadable/,
    )

    const noRootRead = readEcosystemEvidenceIndex({
      evidenceIndexPath: indexPath,
      now: NOW,
    })
    expect(noRootRead.status).toBe('fail')
    expect(noRootRead.digestVerified).toBe(false)
    expect(noRootRead.problems.join(';')).toMatch(
      /root is missing or unreadable/,
    )
    const mapped = evaluateEcosystemEvidence(noRootRead)
    expect(mapped.evidenceIndex.status).toBe('fail')
    expect(mapped.products.admin.status).toBe('fail')

    const synthetic = evaluateEcosystemEvidence({
      status: 'pass',
      integrityOk: true,
      digestVerified: false,
      problems: [],
      reports: noRootVerify.reports,
      indexPath,
    })
    expect(synthetic.evidenceIndex.status).toBe('fail')
    expect(synthetic.products.admin.status).toBe('fail')
  })

  it('verifies report document conclusion and metadata after digest match', () => {
    const root = workspace()
    const cases: Array<{ content: string; pattern: RegExp }> = [
      {
        content: reportDocument({ conclusion: 'failure' }),
        pattern: /conclusion/,
      },
      { content: reportDocument({ runId: 99 }), pattern: /runId/ },
      {
        content: reportDocument({ product: 'other-product' }),
        pattern: /product/,
      },
      {
        content: reportDocument({ commit: OTHER_COMMIT }),
        pattern: /commit/,
      },
      {
        content: reportDocument({
          generatedAt: '2026-12-07T10:00:00.000Z',
        }),
        pattern: /generatedAt/,
      },
    ]
    cases.forEach((testCase, index) => {
      const relative = `reports/doc-${index}.json`
      writeFixture(root, relative, testCase.content)
      const verified = verifyEcosystemEvidenceIndex(
        baseIndex({
          reports: [
            reportEntry({
              path: relative,
              sha256: sha(testCase.content),
            }),
          ],
        }),
        { root, now: NOW },
      )
      expect(verified.ok).toBe(false)
      expect(verified.problems.join(';')).toMatch(testCase.pattern)
    })
  })

  it('binds index stage and core/ui/cli versions to the target', () => {
    const root = workspace()
    const registry = baseIndex({ stage: 'registry' })

    const defaultStage = verifyEcosystemEvidenceIndex(registry, {
      root,
      now: NOW,
    })
    expect(defaultStage.ok).toBe(false)
    expect(defaultStage.problems.join(';')).toMatch(
      /stage registry does not match expected stage candidate/,
    )

    const explicit = verifyEcosystemEvidenceIndex(registry, {
      root,
      now: NOW,
      expectedStage: 'registry',
      expectedCoreVersion: '0.2.0',
      expectedUiVersion: '0.2.0',
      expectedCliVersion: '0.2.0',
    })
    expect(explicit.ok).toBe(true)

    const mismatches: Array<{
      options: Record<string, unknown>
      pattern: RegExp
    }> = [
      {
        options: { expectedCoreVersion: '0.2.0-rc.13' },
        pattern: /core\.version/,
      },
      {
        options: { expectedUiVersion: '0.2.0-rc.13' },
        pattern: /ui\.version/,
      },
      {
        options: { expectedCliVersion: '0.2.0-rc.13' },
        pattern: /cli\.version/,
      },
      {
        options: { expectedSdkVersion: '0.2.0-rc.13' },
        pattern: /cli\/sdk version/,
      },
    ]
    for (const mismatch of mismatches) {
      const verified = verifyEcosystemEvidenceIndex(baseIndex(), {
        root,
        now: NOW,
        ...mismatch.options,
      })
      expect(verified.ok).toBe(false)
      expect(verified.problems.join(';')).toMatch(mismatch.pattern)
    }

    const reportContent = reportDocument()
    writeFixture(root, 'reports/registry.json', reportContent)
    const reportIndex = baseIndex({
      stage: 'registry',
      reports: [
        reportEntry({
          path: 'reports/registry.json',
          sha256: sha(reportContent),
        }),
      ],
    })
    const indexPath = path.join(root, 'temp/release/evidence-index.json')
    writeFixture(
      root,
      'temp/release/evidence-index.json',
      JSON.stringify(reportIndex),
    )
    const readRegistry = readEcosystemEvidenceIndex({
      evidenceIndexPath: indexPath,
      root,
      stage: 'registry',
      now: NOW,
      expectedCoreVersion: '0.2.0',
      expectedUiVersion: '0.2.0',
      expectedCliVersion: '0.2.0',
    })
    expect(readRegistry.status).toBe('pass')

    const readAsCandidate = readEcosystemEvidenceIndex({
      evidenceIndexPath: indexPath,
      root,
      now: NOW,
    })
    expect(readAsCandidate.status).toBe('fail')
  })

  it('matches complete repository identity and rejects lookalikes', () => {
    const root = workspace()
    const goodSource = 'https://github.com/baicie/zeus'
    const goodContent = reportDocument({
      commit: CORE_COMMIT,
      sourceRepo: goodSource,
    })
    writeFixture(root, 'reports/core.json', goodContent)

    const good = verifyEcosystemEvidenceIndex(
      baseIndex({
        core: coreIdentity(goodSource),
        reports: [
          reportEntry({
            sourceRepo: goodSource,
            commit: CORE_COMMIT,
            path: 'reports/core.json',
            sha256: sha(goodContent),
          }),
        ],
      }),
      { root, now: NOW },
    )
    expect(good.ok).toBe(true)

    const scpSource = ['git', '@', 'github.com:baicie/zeus.git'].join('')
    const scpContent = reportDocument({
      commit: CORE_COMMIT,
      sourceRepo: scpSource,
    })
    writeFixture(root, 'reports/core-scp.json', scpContent)
    const scp = verifyEcosystemEvidenceIndex(
      baseIndex({
        core: coreIdentity('baicie/zeus'),
        reports: [
          reportEntry({
            sourceRepo: scpSource,
            commit: CORE_COMMIT,
            path: 'reports/core-scp.json',
            sha256: sha(scpContent),
          }),
        ],
      }),
      { root, now: NOW },
    )
    expect(scp.ok).toBe(true)

    const lookalikes = [
      'https://evil.example/zeus',
      'anyone/zeus',
      'https://github.com/anyone/zeus',
    ]
    for (const [index, lookalike] of lookalikes.entries()) {
      const content = reportDocument({
        commit: CORE_COMMIT,
        sourceRepo: lookalike,
      })
      const relative = `reports/lookalike-${index}.json`
      writeFixture(root, relative, content)
      const verified = verifyEcosystemEvidenceIndex(
        baseIndex({
          core: coreIdentity('https://github.com/baicie/zeus'),
          reports: [
            reportEntry({
              type: 'lookalike',
              sourceRepo: lookalike,
              commit: CORE_COMMIT,
              path: relative,
              sha256: sha(content),
            }),
          ],
        }),
        { root, now: NOW },
      )
      expect(verified.ok).toBe(false)
      expect(verified.problems.join(';')).toMatch(
        /does not name a known source repository/,
      )
    }
  })

  it('requires review evidence files instead of env booleans', () => {
    const root = workspace()
    const missingPath = path.join(root, 'temp/release/manual-a11y.json')
    expect(
      readReviewGateEvidence(missingPath, 'Manual a11y', UI_COMMIT),
    ).toEqual({
      status: 'not_run',
      evidence: `Manual a11y evidence file missing at ${missingPath}`,
    })
    expect(
      readReviewGateEvidence(undefined, 'Cross-platform', UI_COMMIT).status,
    ).toBe('not_run')

    const approvalFile = path.join(root, 'approval.json')
    writeFileSync(
      approvalFile,
      JSON.stringify({
        source: 'release-board',
        commit: UI_COMMIT,
        conclusion: 'approved',
      }),
    )
    expect(
      readReviewGateEvidence(
        approvalFile,
        'Joint release approval',
        UI_COMMIT,
        ['pass', 'passed', 'approved'],
      ).status,
    ).toBe('pass')

    expect(
      evaluateReviewGateEvidence(
        { commit: UI_COMMIT, conclusion: 'pass' },
        'Manual a11y',
        UI_COMMIT,
      ).status,
    ).toBe('fail')
    expect(
      evaluateReviewGateEvidence(
        { source: 'qa', commit: 'abc', conclusion: 'pass' },
        'Manual a11y',
        UI_COMMIT,
      ).status,
    ).toBe('fail')
    expect(
      evaluateReviewGateEvidence(
        { source: 'qa', commit: OTHER_COMMIT, conclusion: 'pass' },
        'Manual a11y',
        UI_COMMIT,
      ).status,
    ).toBe('fail')
    expect(
      evaluateReviewGateEvidence(
        { source: 'qa', commit: UI_COMMIT, conclusion: 'fail' },
        'Manual a11y',
        UI_COMMIT,
      ).status,
    ).toBe('fail')

    const joint = evaluateJointReadiness({
      ...ready,
      manualA11y: {
        status: 'not_run',
        evidence: 'Manual a11y evidence file missing',
      },
    })
    expect(joint.decision).toBe('NOT_READY')
    expect(joint.blockers).toContain(
      'manual-a11y: Manual a11y evidence file missing',
    )

    const sourceText = readFileSync(
      path.join(process.cwd(), 'scripts/checks/release/joint-readiness.ts'),
      'utf8',
    )
    expect(sourceText).not.toMatch(/ZEUS_MANUAL_A11Y\s*===/)
    expect(sourceText).not.toMatch(/ZEUS_CROSS_PLATFORM\s*===/)
    expect(sourceText).not.toMatch(/ZEUS_JOINT_RELEASE_APPROVED\s*===/)
  })
})
