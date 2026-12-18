/**
 * Read-only verifier for the shared `zeus.release-evidence-index/v1` index.
 *
 * The ecosystem repository generates the index; this module validates the
 * index on the Core/UI side instead of trusting local temp reports or
 * environment variables. It validates schema, stage, identities, report
 * source/commit binding, freshness, duplicate/latest-attempt rules, and
 * recomputes report digests when the evidence root is readable.
 */
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

export const EVIDENCE_INDEX_SCHEMA = 'zeus.release-evidence-index/v1'
export const EVIDENCE_INDEX_STAGES = ['candidate', 'registry'] as const
export const DEFAULT_EVIDENCE_INDEX_STAGE: EvidenceIndexStage = 'candidate'
export const DEFAULT_MAX_REPORT_AGE_MS = 7 * 24 * 60 * 60 * 1000

const FUTURE_SKEW_MS = 5 * 60 * 1000
const FULL_SHA = /^[0-9a-f]{40}$/
const SHA256_HEX = /^[0-9a-f]{64}$/
const ISO_TIMESTAMP =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/
const STATUSES = ['pass', 'fail', 'not_run'] as const
const SELF_DIGEST_KEYS = ['sha256', 'digest', 'selfSha256', 'indexSha256']

export type EvidenceIndexStage = (typeof EVIDENCE_INDEX_STAGES)[number]
export type EvidenceReportStatus = (typeof STATUSES)[number]
export type EvidenceIndexReadStatus = EvidenceReportStatus

export interface EvidenceIndexCoreIdentity {
  readonly version: string
  readonly repository: string
  readonly commit: string
  readonly treeSha256: string
  readonly lockfileSha256: string
}

export interface EvidenceIndexUiIdentity {
  readonly version: string
  readonly repository: string
  readonly commit: string
  readonly candidateCommit: string
  readonly treeSha256: string
  readonly lockfileSha256: string
}

export interface EvidenceIndexEcosystemIdentity {
  readonly commit: string
  readonly lockfileSha256: string
}

export interface EvidenceIndexCliIdentity {
  readonly version: string
  readonly commit: string
  readonly packageSha256: string
  readonly published: boolean
}

export interface EvidenceIndexIdentity {
  readonly stage: EvidenceIndexStage
  readonly core: EvidenceIndexCoreIdentity
  readonly ui: EvidenceIndexUiIdentity
  readonly ecosystem: EvidenceIndexEcosystemIdentity
  readonly cli: EvidenceIndexCliIdentity
}

export interface EvidenceIndexReport {
  readonly type: string
  readonly product: string
  readonly sourceRepo: string | null
  readonly commit: string | null
  readonly workflow: string | null
  readonly runId: number | null
  readonly attempt: number | null
  readonly path: string | null
  readonly sha256: string | null
  readonly generatedAt: string | null
  readonly status: EvidenceReportStatus
  readonly problems: readonly string[]
}

export interface EvidenceIndexVerificationOptions {
  /** Evidence root the index's relative report paths resolve against. */
  readonly root?: string
  readonly now?: number
  readonly maxReportAgeMs?: number
  /** Evidence stage the index must match; defaults to `candidate`. */
  readonly stage?: EvidenceIndexStage
  readonly expectedStage?: EvidenceIndexStage
  /** Optional target versions the index identity must match. */
  readonly expectedCoreVersion?: string
  readonly expectedUiVersion?: string
  readonly expectedCliVersion?: string
  readonly expectedSdkVersion?: string
  /** Optional checked-out commits the index identity must bind to. */
  readonly expectedCoreCommit?: string
  readonly expectedUiCommit?: string
  readonly readFile?: (file: string) => Buffer | string
}

export interface EvidenceIndexVerification {
  readonly ok: boolean
  readonly problems: readonly string[]
  readonly reports: readonly EvidenceIndexReport[]
  readonly identity?: EvidenceIndexIdentity
  readonly digestVerified: boolean
}

export interface ReadEcosystemEvidenceOptions extends EvidenceIndexVerificationOptions {
  readonly evidenceIndexPath?: string
  readonly ecosystemRoot?: string
  readonly readFile?: (file: string) => Buffer | string
}

export interface EvidenceIndexReadResult {
  readonly status: EvidenceIndexReadStatus
  readonly indexPath?: string
  readonly root?: string
  /** True when schema/identity/path/commit/freshness/digest checks passed. */
  readonly integrityOk: boolean
  readonly digestVerified: boolean
  readonly problems: readonly string[]
  readonly reports: readonly EvidenceIndexReport[]
  readonly stage?: EvidenceIndexStage
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function sha256Hex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function fullCommit(value: unknown): value is string {
  return typeof value === 'string' && FULL_SHA.test(value)
}

function sha256Value(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX.test(value)
}

function isoTimestamp(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    ISO_TIMESTAMP.test(value) &&
    Number.isFinite(Date.parse(value))
  )
}

function positiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}

function repoKey(value: string): string {
  let text = value.trim().replace(/^git\+/i, '')
  const scp = /^(?:[^@/]+@)?([^:/]+):(.+)$/.exec(text)
  if (scp && !text.includes('://')) {
    text = `https://${scp[1]}/${scp[2]}`
  }
  if (text.includes('://')) {
    try {
      const url = new URL(text)
      const host = url.hostname.toLowerCase()
      const pathParts = url.pathname
        .split('/')
        .filter(Boolean)
        .map(part => part.replace(/\.git$/i, ''))
      if (pathParts.length === 0) return host
      return `${host}/${pathParts.join('/').toLowerCase()}`
    } catch {
      return text.toLowerCase()
    }
  }
  text = text.replace(/\/+$/, '').replace(/\.git$/i, '')
  const parts = text.split('/').filter(Boolean)
  if (parts.length === 0) return text.toLowerCase()
  if (parts.length === 1) return parts[0].toLowerCase()
  if (parts[0].includes('.')) {
    return `${parts[0].toLowerCase()}/${parts.slice(1).join('/').toLowerCase()}`
  }
  return `github.com/${parts.join('/').toLowerCase()}`
}

function expectedCommitFor(
  sourceRepo: string,
  identity: EvidenceIndexIdentity,
): { readonly role: string; readonly commit: string } | undefined {
  const key = repoKey(sourceRepo)
  if (key === repoKey(identity.core.repository)) {
    return { role: 'core', commit: identity.core.commit }
  }
  if (key === repoKey(identity.ui.repository)) {
    return {
      role: 'ui',
      commit:
        identity.stage === 'candidate'
          ? identity.ui.candidateCommit
          : identity.ui.commit,
    }
  }
  if (key === 'zeus-ecosystem') {
    return { role: 'ecosystem', commit: identity.ecosystem.commit }
  }
  if (key === 'zeus-cli') {
    return { role: 'cli', commit: identity.cli.commit }
  }
  return undefined
}

function lexicalPathProblem(
  relativePath: string,
  label: string,
): string | undefined {
  if (relativePath.trim() === '') {
    return `${label} must be a non-empty relative path`
  }
  if (relativePath.includes('\0')) {
    return `${label} ${JSON.stringify(relativePath)} contains a NUL byte`
  }
  if (
    path.isAbsolute(relativePath) ||
    /^[a-z]:/i.test(relativePath) ||
    relativePath.startsWith('\\')
  ) {
    return `${label} ${JSON.stringify(relativePath)} is absolute; only paths inside the root are allowed`
  }
  if (relativePath.split(/[\\/]+/).includes('..')) {
    return `${label} ${JSON.stringify(relativePath)} escapes the root via ".."; only paths inside the root are allowed`
  }
  return undefined
}

/**
 * Resolve a relative report path inside `root`. Rejects absolute paths,
 * drive letters, NUL bytes and any `..` segment. Only lexical containment is
 * checked (matching the ecosystem index generator).
 */
export function resolveEvidenceReportPath(
  root: string,
  relativePath: string,
  label = 'path',
): string {
  const problem = lexicalPathProblem(relativePath, label)
  if (problem) throw new Error(problem)
  const rootAbs = path.resolve(root)
  const absolute = path.resolve(rootAbs, relativePath)
  const rel = path.relative(rootAbs, absolute)
  if (
    rel === '' ||
    rel === '..' ||
    rel.startsWith(`..${path.sep}`) ||
    path.isAbsolute(rel)
  ) {
    throw new Error(
      `${label} ${JSON.stringify(relativePath)} escapes the root ${rootAbs}`,
    )
  }
  return absolute
}

function validateIdentity(
  value: unknown,
  problems: string[],
): EvidenceIndexIdentity | undefined {
  if (!isRecord(value)) {
    problems.push('evidence index must be a JSON object')
    return undefined
  }
  const stageValue = value.stage
  if (
    typeof stageValue !== 'string' ||
    !EVIDENCE_INDEX_STAGES.includes(stageValue as EvidenceIndexStage)
  ) {
    problems.push(
      `stage must be one of ${EVIDENCE_INDEX_STAGES.join(', ')}, got ${JSON.stringify(stageValue)}`,
    )
  }
  for (const key of SELF_DIGEST_KEYS) {
    if (key in value) {
      problems.push(
        `index must not carry a digest of itself (top-level ${key})`,
      )
    }
  }

  const before = problems.length
  const requireString = (raw: unknown, label: string): string => {
    if (!isNonEmptyString(raw)) {
      problems.push(`${label} must be a non-empty string`)
      return ''
    }
    return raw
  }
  const requireCommit = (raw: unknown, label: string): string => {
    if (!fullCommit(raw)) {
      problems.push(
        `${label} must be a full 40-character lowercase hex commit, got ${JSON.stringify(raw)}`,
      )
      return ''
    }
    return raw
  }
  const requireSha = (raw: unknown, label: string): string => {
    if (!sha256Value(raw)) {
      problems.push(
        `${label} must be 64 lowercase hex characters, got ${JSON.stringify(raw)}`,
      )
      return ''
    }
    return raw
  }

  const core = value.core
  const ui = value.ui
  const ecosystem = value.ecosystem
  const cli = value.cli
  if (!isRecord(core)) problems.push('core identity is required')
  if (!isRecord(ui)) problems.push('ui identity is required')
  if (!isRecord(ecosystem)) problems.push('ecosystem identity is required')
  if (!isRecord(cli)) problems.push('cli identity is required')

  const coreIdentity = isRecord(core)
    ? {
        version: requireString(core.version, 'core.version'),
        repository: requireString(core.repository, 'core.repository'),
        commit: requireCommit(core.commit, 'core.commit'),
        treeSha256: requireSha(core.treeSha256, 'core.treeSha256'),
        lockfileSha256: requireSha(core.lockfileSha256, 'core.lockfileSha256'),
      }
    : undefined
  const uiIdentity = isRecord(ui)
    ? {
        version: requireString(ui.version, 'ui.version'),
        repository: requireString(ui.repository, 'ui.repository'),
        commit: requireCommit(ui.commit, 'ui.commit'),
        candidateCommit: requireCommit(
          ui.candidateCommit,
          'ui.candidateCommit',
        ),
        treeSha256: requireSha(ui.treeSha256, 'ui.treeSha256'),
        lockfileSha256: requireSha(ui.lockfileSha256, 'ui.lockfileSha256'),
      }
    : undefined
  const ecosystemIdentity = isRecord(ecosystem)
    ? {
        commit: requireCommit(ecosystem.commit, 'ecosystem.commit'),
        lockfileSha256: requireSha(
          ecosystem.lockfileSha256,
          'ecosystem.lockfileSha256',
        ),
      }
    : undefined
  let cliIdentity: EvidenceIndexCliIdentity | undefined
  if (isRecord(cli)) {
    const published = cli.published
    if (typeof published !== 'boolean') {
      problems.push('cli.published must be a boolean')
    }
    cliIdentity = {
      version: requireString(cli.version, 'cli.version'),
      commit: requireCommit(cli.commit, 'cli.commit'),
      packageSha256: requireSha(cli.packageSha256, 'cli.packageSha256'),
      published: typeof published === 'boolean' ? published : false,
    }
  }

  if (
    problems.length > before ||
    !coreIdentity ||
    !uiIdentity ||
    !ecosystemIdentity ||
    !cliIdentity ||
    typeof stageValue !== 'string' ||
    !EVIDENCE_INDEX_STAGES.includes(stageValue as EvidenceIndexStage)
  ) {
    return undefined
  }
  return {
    stage: stageValue as EvidenceIndexStage,
    core: coreIdentity,
    ui: uiIdentity,
    ecosystem: ecosystemIdentity,
    cli: cliIdentity,
  }
}

function validateArtifacts(value: unknown, problems: string[]): void {
  if (!Array.isArray(value)) {
    problems.push('artifacts must be an array')
    return
  }
  const seen = new Map<string, string>()
  value.forEach((artifact, index) => {
    const label = `artifacts[${index}]`
    if (!isRecord(artifact)) {
      problems.push(`${label} must be an object`)
      return
    }
    if (!isNonEmptyString(artifact.name)) {
      problems.push(`${label}.name must be a non-empty string`)
      return
    }
    if (!isNonEmptyString(artifact.version)) {
      problems.push(`${label}.version must be a non-empty string`)
      return
    }
    if (!isNonEmptyString(artifact.source)) {
      problems.push(`${label}.source must be a non-empty string`)
      return
    }
    if (!sha256Value(artifact.sha256)) {
      problems.push(`${label}.sha256 must be 64 lowercase hex characters`)
      return
    }
    const key = `${artifact.name}\u0000${artifact.version}`
    const previous = seen.get(key)
    if (previous !== undefined && previous !== artifact.sha256) {
      problems.push(
        `conflicting digests for artifact ${artifact.name}@${artifact.version}: ${previous} vs ${artifact.sha256}`,
      )
    } else if (previous === undefined) {
      seen.set(key, artifact.sha256)
    }
  })
}

interface ParsedReport {
  readonly label: string
  readonly report: EvidenceIndexReport
  readonly hardProblems: readonly string[]
}

function parseReport(
  raw: unknown,
  index: number,
  identity: EvidenceIndexIdentity | undefined,
  now: number,
  maxReportAgeMs: number,
): ParsedReport | undefined {
  const label = `reports[${index}]`
  if (!isRecord(raw)) return undefined

  const hardProblems: string[] = []
  const addProblem = (message: string) =>
    hardProblems.push(`${label}: ${message}`)

  const statusValue = raw.status
  if (
    typeof statusValue !== 'string' ||
    !STATUSES.includes(statusValue as EvidenceReportStatus)
  ) {
    addProblem(
      `status must be "pass", "fail" or "not_run", got ${JSON.stringify(statusValue)}`,
    )
    return undefined
  }
  const status = statusValue as EvidenceReportStatus
  const requirePass = status === 'pass'

  const type = isNonEmptyString(raw.type) ? raw.type : ''
  if (type === '') addProblem('type must be a non-empty string')
  const product = isNonEmptyString(raw.product) ? raw.product : ''
  if (product === '') addProblem('product must be a non-empty string')

  let sourceRepo: string | null = null
  if (isNonEmptyString(raw.sourceRepo)) {
    sourceRepo = raw.sourceRepo
  } else if (raw.sourceRepo == null && !requirePass) {
    sourceRepo = null
  } else {
    addProblem('sourceRepo must be a non-empty string')
  }

  let commit: string | null = null
  if (raw.commit == null && !requirePass) {
    commit = null
  } else if (fullCommit(raw.commit)) {
    commit = raw.commit
  } else {
    addProblem(
      `commit must be a full 40-character lowercase hex commit, got ${JSON.stringify(raw.commit)}`,
    )
  }

  let workflow: string | null = null
  if (raw.workflow == null && !requirePass) {
    workflow = null
  } else if (isNonEmptyString(raw.workflow)) {
    workflow = raw.workflow
  } else {
    addProblem('workflow must be a non-empty string')
  }

  let runId: number | null = null
  if (raw.runId == null && !requirePass) {
    runId = null
  } else if (positiveInt(raw.runId)) {
    runId = raw.runId
  } else {
    addProblem('runId must be a positive integer')
  }

  let attempt: number | null = null
  if (raw.attempt == null && !requirePass) {
    attempt = null
  } else if (positiveInt(raw.attempt)) {
    attempt = raw.attempt
  } else {
    addProblem('attempt must be a positive integer')
  }

  let reportPath: string | null = null
  if (raw.path == null && !requirePass) {
    reportPath = null
  } else if (isNonEmptyString(raw.path)) {
    reportPath = raw.path
    const pathProblem = lexicalPathProblem(raw.path, `${label}.path`)
    if (pathProblem) hardProblems.push(pathProblem)
  } else {
    addProblem('path must be a non-empty relative path')
  }

  let sha256: string | null = null
  if (raw.sha256 == null && !requirePass) {
    sha256 = null
  } else if (sha256Value(raw.sha256)) {
    sha256 = raw.sha256
  } else {
    addProblem('sha256 must be 64 lowercase hex characters')
  }

  let generatedAt: string | null = null
  if (raw.generatedAt == null && !requirePass) {
    generatedAt = null
  } else if (isoTimestamp(raw.generatedAt)) {
    generatedAt = raw.generatedAt
  } else {
    addProblem(
      `generatedAt must be an ISO-8601 timestamp with timezone, got ${JSON.stringify(raw.generatedAt)}`,
    )
  }

  const declaredProblems: string[] = []
  if (raw.problems !== undefined) {
    if (
      !Array.isArray(raw.problems) ||
      !raw.problems.every(problem => typeof problem === 'string')
    ) {
      addProblem('problems must be an array of strings')
    } else {
      declaredProblems.push(...raw.problems)
    }
  }

  if (requirePass && generatedAt !== null) {
    const generatedMs = Date.parse(generatedAt)
    if (generatedMs > now + FUTURE_SKEW_MS) {
      addProblem(`report generatedAt ${generatedAt} is in the future`)
    } else if (now - generatedMs > maxReportAgeMs) {
      addProblem(
        `report generatedAt ${generatedAt} is expired (older than ${maxReportAgeMs} ms)`,
      )
    }
  }

  if (requirePass && identity && sourceRepo !== null && commit !== null) {
    const expected = expectedCommitFor(sourceRepo, identity)
    if (!expected) {
      addProblem(
        `sourceRepo ${JSON.stringify(sourceRepo)} does not name a known source repository`,
      )
    } else if (commit !== expected.commit) {
      addProblem(
        `report commit ${commit} does not match the ${expected.role} commit ${expected.commit} for stage ${identity.stage}`,
      )
    }
  }

  const effectiveStatus: EvidenceReportStatus =
    status === 'pass' && hardProblems.length > 0 ? 'fail' : status
  const report: EvidenceIndexReport = {
    type,
    product,
    sourceRepo,
    commit,
    workflow,
    runId,
    attempt,
    path: reportPath,
    sha256,
    generatedAt,
    status: effectiveStatus,
    problems: [...declaredProblems, ...hardProblems],
  }
  return { label, report, hardProblems }
}

function selectEffectiveReports(
  parsed: readonly ParsedReport[],
  problems: string[],
): EvidenceIndexReport[] {
  const groups = new Map<string, ParsedReport[]>()
  for (const entry of parsed) {
    const key = [
      entry.report.type,
      entry.report.product,
      entry.report.sourceRepo ?? '',
      entry.report.workflow ?? '',
    ].join('\u0000')
    const bucket = groups.get(key)
    if (bucket) bucket.push(entry)
    else groups.set(key, [entry])
  }

  const reports: EvidenceIndexReport[] = []
  for (const bucket of groups.values()) {
    const maxRunId = Math.max(...bucket.map(entry => entry.report.runId ?? -1))
    const inRun = bucket.filter(
      entry => (entry.report.runId ?? -1) === maxRunId,
    )
    const maxAttempt = Math.max(
      ...inRun.map(entry => entry.report.attempt ?? -1),
    )
    const latest = inRun.filter(
      entry => (entry.report.attempt ?? -1) === maxAttempt,
    )
    const first = latest[0]
    if (!first) continue
    const conflicting = latest.find(
      entry =>
        entry.report.path !== first.report.path ||
        entry.report.commit !== first.report.commit ||
        entry.report.sha256 !== first.report.sha256 ||
        entry.report.generatedAt !== first.report.generatedAt ||
        entry.report.status !== first.report.status,
    )

    let report = first.report
    if (conflicting) {
      const problem = `${first.label}: conflicting report records for run ${maxRunId} attempt ${maxAttempt} (${latest.map(entry => entry.report.path ?? '<none>').join(', ')})`
      problems.push(problem)
      report = {
        ...report,
        status: 'fail',
        problems: [...report.problems, problem],
      }
    }
    reports.push(report)
  }
  return reports.sort(
    (left, right) =>
      left.type.localeCompare(right.type) ||
      left.product.localeCompare(right.product) ||
      (left.sourceRepo ?? '').localeCompare(right.sourceRepo ?? '') ||
      (left.workflow ?? '').localeCompare(right.workflow ?? ''),
  )
}

function readBytes(
  readFile: (file: string) => Buffer | string,
  absolutePath: string,
): Buffer {
  const value = readFile(absolutePath)
  return Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8')
}

function verifyReportDocument(
  report: EvidenceIndexReport,
  bytes: Buffer,
): string | undefined {
  let doc: unknown
  try {
    doc = JSON.parse(bytes.toString('utf8'))
  } catch (error) {
    return `report file is not valid JSON: ${error instanceof Error ? error.message : String(error)}`
  }
  if (!isRecord(doc)) return 'report file must be a JSON object'
  if (doc.conclusion !== 'success') {
    return `report file conclusion is ${JSON.stringify(doc.conclusion)}, not "success"`
  }
  if (!fullCommit(doc.commit)) {
    return `report file commit must be a full 40-character lowercase hex commit, got ${JSON.stringify(doc.commit)}`
  }
  if (doc.commit !== report.commit) {
    return `report file records commit ${doc.commit}, but the index names ${report.commit}`
  }
  if (!isoTimestamp(doc.generatedAt)) {
    return `report file generatedAt must be an ISO-8601 timestamp with timezone, got ${JSON.stringify(doc.generatedAt)}`
  }
  if (doc.generatedAt !== report.generatedAt) {
    return `report file generatedAt ${doc.generatedAt} does not match the index generatedAt ${report.generatedAt}`
  }
  const fields = [
    'type',
    'product',
    'sourceRepo',
    'workflow',
    'runId',
    'attempt',
  ] as const
  for (const field of fields) {
    if (doc[field] !== undefined && doc[field] !== report[field]) {
      return `report file ${field} ${JSON.stringify(doc[field])} does not match the index ${field} ${JSON.stringify(report[field])}`
    }
  }
  return undefined
}

function verifyReportDigests(
  reports: readonly EvidenceIndexReport[],
  root: string,
  readFile: (file: string) => Buffer | string,
  problems: string[],
): EvidenceIndexReport[] {
  return reports.map(report => {
    if (
      report.status !== 'pass' ||
      report.path === null ||
      report.sha256 === null
    ) {
      return report
    }
    const reportName = `${report.type}/${report.product}`
    let absolutePath: string
    try {
      absolutePath = resolveEvidenceReportPath(
        root,
        report.path,
        `${reportName}.path`,
      )
    } catch (error) {
      const message = `report ${reportName}: ${error instanceof Error ? error.message : String(error)}`
      problems.push(message)
      return {
        ...report,
        status: 'fail',
        problems: [...report.problems, message],
      }
    }
    let bytes: Buffer
    try {
      bytes = readBytes(readFile, absolutePath)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      const message =
        code === 'ENOENT'
          ? `report ${reportName} file is missing at ${report.path}`
          : `report ${reportName} file could not be read: ${error instanceof Error ? error.message : String(error)}`
      problems.push(message)
      return {
        ...report,
        status: 'fail',
        problems: [...report.problems, message],
      }
    }
    const computed = sha256Hex(bytes)
    if (computed !== report.sha256) {
      const message = `report ${reportName} file digest ${computed} does not match the index sha256 ${report.sha256}`
      problems.push(message)
      return {
        ...report,
        status: 'fail',
        problems: [...report.problems, message],
      }
    }
    const documentProblem = verifyReportDocument(report, bytes)
    if (documentProblem !== undefined) {
      const message = `report ${reportName}: ${documentProblem}`
      problems.push(message)
      return {
        ...report,
        status: 'fail',
        problems: [...report.problems, message],
      }
    }
    return report
  })
}

function verifyApproval(
  value: unknown,
  root: string | undefined,
  readFile: ((file: string) => Buffer | string) | undefined,
  problems: string[],
): void {
  if (value === undefined || value === null) return
  if (!isRecord(value)) {
    problems.push('approval must be an object when present')
    return
  }
  if (value.sha256 !== undefined && !sha256Value(value.sha256)) {
    problems.push('approval.sha256 must be 64 lowercase hex characters')
  }
  if (value.path === undefined) return
  if (!isNonEmptyString(value.path)) {
    problems.push('approval.path must be a non-empty relative path')
    return
  }
  const pathProblem = lexicalPathProblem(value.path, 'approval.path')
  if (pathProblem) {
    problems.push(pathProblem)
    return
  }
  if (!sha256Value(value.sha256)) {
    problems.push('approval.path requires a 64-character approval.sha256')
    return
  }
  if (!root || !readFile) return
  try {
    const absolutePath = resolveEvidenceReportPath(
      root,
      value.path,
      'approval.path',
    )
    const computed = sha256Hex(readBytes(readFile, absolutePath))
    if (computed !== value.sha256) {
      problems.push(
        `approval reference digest ${computed} does not match approval.sha256 ${value.sha256}`,
      )
    }
  } catch (error) {
    problems.push(
      `approval reference could not be read: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

function rootIsReadable(root: string | undefined): root is string {
  if (!root) return false
  try {
    return existsSync(root) && statSync(root).isDirectory()
  } catch {
    return false
  }
}

/**
 * Verify one evidence index value. `ok` covers structural, identity, path,
 * freshness and digest integrity; report-level statuses (`fail`/`not_run`)
 * remain visible in `reports` so callers can surface them as blockers.
 */
export function verifyEcosystemEvidenceIndex(
  value: unknown,
  options: EvidenceIndexVerificationOptions = {},
): EvidenceIndexVerification {
  const problems: string[] = []
  const now = options.now ?? Date.now()
  const maxReportAgeMs = options.maxReportAgeMs ?? DEFAULT_MAX_REPORT_AGE_MS
  if (!Number.isFinite(now)) problems.push('now must be a finite timestamp')
  if (!Number.isFinite(maxReportAgeMs) || maxReportAgeMs <= 0) {
    problems.push('maxReportAgeMs must be a positive number')
  }

  const identity = validateIdentity(value, problems)
  if (!isRecord(value)) {
    return { ok: false, problems, reports: [], digestVerified: false }
  }
  if (value.schema !== EVIDENCE_INDEX_SCHEMA) {
    problems.push(
      `schema must be ${JSON.stringify(EVIDENCE_INDEX_SCHEMA)}, got ${JSON.stringify(value.schema)}`,
    )
  }

  validateArtifacts(value.artifacts, problems)

  const expectedStage =
    options.expectedStage ?? options.stage ?? DEFAULT_EVIDENCE_INDEX_STAGE
  if (identity && identity.stage !== expectedStage) {
    problems.push(
      `index stage ${identity.stage} does not match expected stage ${expectedStage}`,
    )
  }
  if (
    identity &&
    options.expectedCoreVersion !== undefined &&
    identity.core.version !== options.expectedCoreVersion
  ) {
    problems.push(
      `index core.version ${identity.core.version} does not match expected core version ${options.expectedCoreVersion}`,
    )
  }
  if (
    identity &&
    options.expectedUiVersion !== undefined &&
    identity.ui.version !== options.expectedUiVersion
  ) {
    problems.push(
      `index ui.version ${identity.ui.version} does not match expected ui version ${options.expectedUiVersion}`,
    )
  }
  const expectedCliVersion =
    options.expectedCliVersion ?? options.expectedSdkVersion
  if (
    identity &&
    expectedCliVersion !== undefined &&
    identity.cli.version !== expectedCliVersion
  ) {
    problems.push(
      `index cli.version ${identity.cli.version} does not match expected cli/sdk version ${expectedCliVersion}`,
    )
  }

  if (identity && options.expectedCoreCommit !== undefined) {
    if (identity.core.commit !== options.expectedCoreCommit) {
      problems.push(
        `index core.commit ${identity.core.commit} does not match the checked-out core commit ${options.expectedCoreCommit}`,
      )
    }
  }
  if (identity && options.expectedUiCommit !== undefined) {
    const boundUiCommit =
      identity.stage === 'candidate'
        ? identity.ui.candidateCommit
        : identity.ui.commit
    if (boundUiCommit !== options.expectedUiCommit) {
      problems.push(
        `index ui ${identity.stage === 'candidate' ? 'candidateCommit' : 'commit'} ${boundUiCommit} does not match the checked-out ui commit ${options.expectedUiCommit}`,
      )
    }
  }

  const parsed: ParsedReport[] = []
  if (!Array.isArray(value.reports)) {
    problems.push('reports must be an array')
  } else {
    value.reports.forEach((raw, index) => {
      if (!isRecord(raw)) {
        problems.push(`reports[${index}] must be an object`)
        return
      }
      const entry = parseReport(raw, index, identity, now, maxReportAgeMs)
      if (!entry) {
        problems.push(
          `reports[${index}].status must be "pass", "fail" or "not_run"`,
        )
        return
      }
      problems.push(...entry.hardProblems)
      parsed.push(entry)
    })
  }

  let reports = selectEffectiveReports(parsed, problems)

  const root = options.root ? path.resolve(options.root) : undefined
  const injectedReadFile = options.readFile
  const rootReadable =
    root !== undefined &&
    (rootIsReadable(root) || injectedReadFile !== undefined)
  if (!rootReadable) {
    problems.push(
      'evidence root is missing or unreadable; cannot recompute report digests or verify report metadata',
    )
  }
  const readFile =
    injectedReadFile ??
    (rootReadable ? (file: string) => readFileSync(file) : undefined)
  if (rootReadable && root && readFile) {
    reports = verifyReportDigests(reports, root, readFile, problems)
  }

  verifyApproval(
    value.approval,
    rootReadable ? root : undefined,
    rootReadable ? readFile : undefined,
    problems,
  )

  return {
    ok: problems.length === 0,
    problems,
    reports,
    ...(identity ? { identity } : {}),
    digestVerified: rootReadable,
  }
}

/**
 * Read and verify the ecosystem evidence index. Missing index files and
 * report entries marked `not_run` are reported as `not_run`; corrupt JSON,
 * invalid fields, cross-commit reports, expired reports and digest mismatches
 * are `fail`.
 */
export function readEcosystemEvidenceIndex(
  options: ReadEcosystemEvidenceOptions = {},
): EvidenceIndexReadResult {
  const ecosystemRoot = options.ecosystemRoot
    ? path.resolve(options.ecosystemRoot)
    : options.root
      ? path.resolve(options.root)
      : undefined
  const indexPathValue = options.evidenceIndexPath
    ? path.resolve(ecosystemRoot ?? process.cwd(), options.evidenceIndexPath)
    : ecosystemRoot
      ? path.join(ecosystemRoot, 'temp', 'release', 'evidence-index.json')
      : undefined
  if (!indexPathValue) {
    return {
      status: 'not_run',
      integrityOk: true,
      digestVerified: false,
      problems: ['Ecosystem evidence index path is not configured'],
      reports: [],
    }
  }
  const indexPath = path.resolve(indexPathValue)
  let rawText: string
  try {
    const value = options.readFile
      ? options.readFile(indexPath)
      : readFileSync(indexPath, 'utf8')
    rawText = Buffer.isBuffer(value) ? value.toString('utf8') : String(value)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') {
      return {
        status: 'not_run',
        indexPath,
        ...(ecosystemRoot ? { root: ecosystemRoot } : {}),
        integrityOk: true,
        digestVerified: false,
        problems: [`Ecosystem evidence index is missing: ${indexPath}`],
        reports: [],
      }
    }
    return {
      status: 'fail',
      indexPath,
      ...(ecosystemRoot ? { root: ecosystemRoot } : {}),
      integrityOk: false,
      digestVerified: false,
      problems: [
        `Ecosystem evidence index could not be read: ${error instanceof Error ? error.message : String(error)}`,
      ],
      reports: [],
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (error) {
    return {
      status: 'fail',
      indexPath,
      ...(ecosystemRoot ? { root: ecosystemRoot } : {}),
      integrityOk: false,
      digestVerified: false,
      problems: [
        `Ecosystem evidence index is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      ],
      reports: [],
    }
  }

  const verification = verifyEcosystemEvidenceIndex(parsed, {
    ...(ecosystemRoot ? { root: ecosystemRoot } : {}),
    ...(options.now !== undefined ? { now: options.now } : {}),
    ...(options.maxReportAgeMs !== undefined
      ? { maxReportAgeMs: options.maxReportAgeMs }
      : {}),
    ...(options.stage !== undefined ? { stage: options.stage } : {}),
    ...(options.expectedStage !== undefined
      ? { expectedStage: options.expectedStage }
      : {}),
    ...(options.expectedCoreVersion !== undefined
      ? { expectedCoreVersion: options.expectedCoreVersion }
      : {}),
    ...(options.expectedUiVersion !== undefined
      ? { expectedUiVersion: options.expectedUiVersion }
      : {}),
    ...(options.expectedCliVersion !== undefined
      ? { expectedCliVersion: options.expectedCliVersion }
      : {}),
    ...(options.expectedSdkVersion !== undefined
      ? { expectedSdkVersion: options.expectedSdkVersion }
      : {}),
    ...(options.expectedCoreCommit !== undefined
      ? { expectedCoreCommit: options.expectedCoreCommit }
      : {}),
    ...(options.expectedUiCommit !== undefined
      ? { expectedUiCommit: options.expectedUiCommit }
      : {}),
    ...(options.readFile ? { readFile: options.readFile } : {}),
  })

  const base = {
    indexPath,
    ...(ecosystemRoot ? { root: ecosystemRoot } : {}),
    digestVerified: verification.digestVerified,
    stage: verification.identity?.stage,
  }

  if (!verification.ok) {
    return {
      ...base,
      status: 'fail',
      integrityOk: false,
      problems: verification.problems,
      reports: verification.reports,
    }
  }

  const failing = verification.reports.filter(
    report => report.status === 'fail',
  )
  if (failing.length > 0) {
    return {
      ...base,
      status: 'fail',
      integrityOk: true,
      problems: failing.map(describeFailedReport),
      reports: verification.reports,
    }
  }

  if (verification.reports.length === 0) {
    return {
      ...base,
      status: 'not_run',
      integrityOk: true,
      problems: ['Ecosystem evidence index contains no reports'],
      reports: [],
    }
  }

  const missing = verification.reports.filter(
    report => report.status === 'not_run',
  )
  if (missing.length > 0) {
    return {
      ...base,
      status: 'not_run',
      integrityOk: true,
      problems: missing.map(describeNotRunReport),
      reports: verification.reports,
    }
  }

  return {
    ...base,
    status: 'pass',
    integrityOk: true,
    problems: [],
    reports: verification.reports,
  }
}

export function describeFailedReport(report: EvidenceIndexReport): string {
  const detail =
    report.problems.length > 0 ? `: ${report.problems.join('; ')}` : ''
  const run = report.runId !== null ? ` run ${report.runId}` : ''
  const attempt = report.attempt !== null ? ` attempt ${report.attempt}` : ''
  return `${report.type}/${report.product} (${report.sourceRepo ?? 'unknown source'}) is fail${run}${attempt}${detail}`
}

export function describeNotRunReport(report: EvidenceIndexReport): string {
  const detail =
    report.problems.length > 0 ? `: ${report.problems.join('; ')}` : ''
  return `${report.type}/${report.product} (${report.sourceRepo ?? 'unknown source'}) is not_run${detail}`
}
