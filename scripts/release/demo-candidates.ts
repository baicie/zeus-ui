import type { PackageJsonLike, WorkspacePackage } from './workspace'

import { dirname, relative, resolve } from 'node:path'

import { createExpectedPeerRange } from './zeus-alignment-contract'

export const DEMO_CORE_CANDIDATE_SCHEMA = 'zeus.demo-core-candidate/v1'
export const DEMO_UI_CANDIDATE_SCHEMA = 'zeus.demo-ui-candidate/v1'

export const DEMO_REPOSITORY = 'baicie/zeus-ui'

const FULL_SHA_RE = /^[0-9a-f]{40}$/
const SHA256_RE = /^[0-9a-f]{64}$/
const NATIVE_PLATFORM_PREFIX = '@zeus-js/compiler-native-'
const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
] as const

export interface DemoCorePackage {
  name: string
  version: string
  repository: string
  commit: string
  file: string
  sha256: string
}

export interface DemoCoreCandidate {
  schema: typeof DEMO_CORE_CANDIDATE_SCHEMA
  repository: string
  sourceCommit: string
  coreVersion: string
  target: string
  packages: DemoCorePackage[]
  toolchain?: Record<string, unknown>
}

export interface DemoConsumerClosure {
  consumer: string
  direct: string[]
  closure: string[]
}

export interface DemoUiPackage {
  name: string
  version: string
  repository: string
  commit: string
  file: string
  sha256: string
}

export interface DemoUiCandidate {
  schema: typeof DEMO_UI_CANDIDATE_SCHEMA
  repository: string
  sourceCommit: string
  coreCommit: string
  coreManifestSha256: string
  consumers: DemoConsumerClosure[]
  packages: DemoUiPackage[]
  closure: string[]
  lockfileSha256: string
  toolchain: {
    node: string
    pnpm: string
  }
}

export interface DemoWorkspaceDocument {
  packages?: string[]
  catalog?: Record<string, string>
  overrides?: Record<string, unknown>
  [key: string]: unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireString(value: unknown, field: string): asserts value is string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${field} must be a non-empty string`)
  }
}

export function isPortableRelativePath(value: string): boolean {
  if (!value || value.startsWith('/') || value.startsWith('\\')) return false
  if (/^[a-z]:[\\/]/i.test(value)) return false

  const segments = value.replace(/\\/g, '/').split('/')

  return segments.every(
    segment => segment !== '' && segment !== '..' && segment !== '.',
  )
}

export function portableArchivePath(
  manifestFile: string,
  archiveFile: string,
): string {
  const value = relative(
    dirname(resolve(manifestFile)),
    resolve(archiveFile),
  ).replace(/\\/g, '/')

  if (!isPortableRelativePath(value)) {
    throw new Error(
      `${archiveFile} is not portable relative to ${manifestFile}`,
    )
  }

  return value
}

export function validateCoreCandidate(value: unknown): DemoCoreCandidate {
  if (!isRecord(value)) {
    throw new Error('Core candidate must be a JSON object')
  }

  if (value.schema !== DEMO_CORE_CANDIDATE_SCHEMA) {
    throw new Error(
      `Core candidate schema must be ${DEMO_CORE_CANDIDATE_SCHEMA}`,
    )
  }

  requireString(value.repository, 'repository')

  if (value.repository !== 'baicie/zeus') {
    throw new Error(`Core candidate repository must be baicie/zeus`)
  }

  requireString(value.sourceCommit, 'sourceCommit')

  if (!FULL_SHA_RE.test(value.sourceCommit)) {
    throw new Error('sourceCommit must be a full 40-character SHA')
  }

  requireString(value.coreVersion, 'coreVersion')
  requireString(value.target, 'target')
  if (value.target !== 'x86_64-unknown-linux-gnu') {
    throw new Error(
      `Core candidate target must be x86_64-unknown-linux-gnu, got ${value.target}`,
    )
  }

  if (!Array.isArray(value.packages) || value.packages.length === 0) {
    throw new Error('Core candidate packages must be a non-empty array')
  }

  const packages: DemoCorePackage[] = []
  const names = new Set<string>()

  for (const entry of value.packages) {
    if (!isRecord(entry)) {
      throw new Error('Core candidate package must be an object')
    }

    const name = entry.name
    const version = entry.version
    const repository = entry.repository
    const commit = entry.commit
    const file = entry.file
    const sha256 = entry.sha256

    requireString(name, 'packages[].name')
    requireString(version, 'packages[].version')
    requireString(repository, 'packages[].repository')
    requireString(commit, 'packages[].commit')
    requireString(file, 'packages[].file')
    requireString(sha256, 'packages[].sha256')

    if (!name.startsWith('@zeus-js/')) {
      throw new Error(`${name} is not a @zeus-js package`)
    }

    if (repository !== value.repository) {
      throw new Error(`${name}.repository must be ${value.repository}`)
    }

    if (commit !== value.sourceCommit) {
      throw new Error(`${name}.commit must match the Core sourceCommit`)
    }

    if (!FULL_SHA_RE.test(commit)) {
      throw new Error(`${name}.commit must be a full 40-character SHA`)
    }

    if (!SHA256_RE.test(sha256)) {
      throw new Error(`${name}.sha256 must be 64 lowercase hex characters`)
    }

    if (!isPortableRelativePath(file)) {
      throw new Error(`${name}.file must be a portable relative path`)
    }

    if (names.has(name)) {
      throw new Error(`Core candidate declares ${name} more than once`)
    }

    names.add(name)
    packages.push({
      name,
      version,
      repository,
      commit,
      file,
      sha256,
    })
  }

  return {
    schema: DEMO_CORE_CANDIDATE_SCHEMA,
    repository: value.repository,
    sourceCommit: value.sourceCommit,
    coreVersion: value.coreVersion,
    target: value.target,
    packages,
    ...(isRecord(value.toolchain) ? { toolchain: value.toolchain } : {}),
  }
}

export function corePackageVersions(
  candidate: DemoCoreCandidate,
): Map<string, string> {
  return new Map(candidate.packages.map(pkg => [pkg.name, pkg.version]))
}

export function coreFileOverrides(
  candidate: DemoCoreCandidate,
  destination: string,
): Record<string, string> {
  if (!isPortableRelativePath(destination)) {
    throw new Error('override destination must be a portable relative path')
  }

  const overrides: Record<string, string> = {}

  for (const pkg of candidate.packages) {
    const filename = pkg.file.replace(/\\/g, '/').split('/').pop()

    if (!filename) {
      throw new Error(`${pkg.name}.file has no filename`)
    }

    overrides[pkg.name] = pkg.name.startsWith(NATIVE_PLATFORM_PREFIX)
      ? `file:./${destination}/extracted/${safePackageDirectory(pkg.name)}`
      : `file:./${destination}/${filename}`
  }

  return overrides
}

export function safePackageDirectory(name: string): string {
  return name.replace(/^@/, '').replace(/[^\w.-]+/g, '-')
}

export function mergeWorkspaceOverrides(
  document: DemoWorkspaceDocument,
  additions: Record<string, string>,
): DemoWorkspaceDocument {
  const current = document.overrides ?? {}

  if (!isRecord(current)) {
    throw new Error('pnpm-workspace.yaml overrides must be an object')
  }

  const overrides: Record<string, unknown> = { ...current }

  for (const [name, value] of Object.entries(additions)) {
    const existing = overrides[name]

    if (existing !== undefined && existing !== value) {
      throw new Error(
        `pnpm-workspace.yaml already overrides ${name} as ${JSON.stringify(existing)}`,
      )
    }

    overrides[name] = value
  }

  return {
    ...document,
    overrides,
  }
}

export function alignManifestToCore(
  packageJson: PackageJsonLike,
  versions: Map<string, string>,
  peerRange: string,
): {
  changed: boolean
  packageJson: PackageJsonLike
} {
  const next = JSON.parse(JSON.stringify(packageJson)) as PackageJsonLike
  let changed = false

  for (const field of DEPENDENCY_FIELDS) {
    const dependencies = next[field]

    if (!dependencies) continue

    for (const [name, current] of Object.entries(dependencies)) {
      if (!name.startsWith('@zeus-js/')) continue

      const version = versions.get(name)

      if (!version) {
        throw new Error(`${field}.${name} has no package in the Core candidate`)
      }

      const expected =
        field === 'peerDependencies' && name === '@zeus-js/zeus'
          ? peerRange
          : version

      if (current !== expected) {
        dependencies[name] = expected
        changed = true
      }
    }
  }

  return {
    changed,
    packageJson: next,
  }
}

function collectDirectConsumers(packageJson: PackageJsonLike): string[] {
  const names = new Set<string>()

  for (const field of DEPENDENCY_FIELDS) {
    const dependencies = packageJson[field]

    if (!dependencies) continue

    for (const name of Object.keys(dependencies)) {
      if (name.startsWith('@zeus-web/')) {
        names.add(name)
      }
    }
  }

  return [...names].sort()
}

function collectWorkspaceDependencies(packageJson: PackageJsonLike): string[] {
  const names = new Set<string>()

  for (const field of DEPENDENCY_FIELDS) {
    const dependencies = packageJson[field]

    if (!dependencies) continue

    for (const [name, version] of Object.entries(dependencies)) {
      if (version === 'workspace:*' || version.startsWith('workspace:')) {
        names.add(name)
      }
    }
  }

  return [...names].sort()
}

export function collectConsumerClosures(
  packages: WorkspacePackage[],
  consumerManifests: Record<string, PackageJsonLike>,
): DemoConsumerClosure[] {
  const byName = new Map(packages.map(pkg => [pkg.name, pkg]))
  const results: DemoConsumerClosure[] = []

  for (const consumer of Object.keys(consumerManifests).sort()) {
    const direct = collectDirectConsumers(consumerManifests[consumer])
    const closure = new Set<string>()

    const visit = (name: string): void => {
      if (closure.has(name)) return

      const pkg = byName.get(name)

      if (!pkg) {
        throw new Error(
          `${consumer} consumes missing workspace package ${name}`,
        )
      }

      closure.add(name)

      for (const dependency of collectWorkspaceDependencies(pkg.packageJson)) {
        if (dependency.startsWith('@zeus-web/')) {
          visit(dependency)
        }
      }
    }

    for (const name of direct) visit(name)

    results.push({
      consumer,
      direct,
      closure: [...closure].sort(),
    })
  }

  return results
}

export function unionConsumerClosure(
  consumers: DemoConsumerClosure[],
): string[] {
  const names = new Set<string>()

  for (const consumer of consumers) {
    for (const name of consumer.closure) names.add(name)
  }

  return [...names].sort()
}

export function resolveExactBuildTargets<
  T extends {
    shortName: string
    fullName: string
  },
>(packages: T[], requested: string[]): T[] {
  if (requested.length === 0) {
    throw new Error('--exact needs at least one package name')
  }

  const targets: T[] = []
  const seen = new Set<string>()

  for (const name of requested) {
    const matches = packages.filter(
      pkg => pkg.shortName === name || pkg.fullName === name,
    )

    if (matches.length === 0) {
      throw new Error(
        `exact build target "${name}" does not name a workspace package`,
      )
    }

    if (matches.length > 1) {
      throw new Error(`exact build target "${name}" is ambiguous`)
    }

    const match = matches[0]

    if (seen.has(match.fullName)) continue

    seen.add(match.fullName)
    targets.push(match)
  }

  return targets
}

function collectExportTargets(value: unknown, targets: Set<string>): void {
  if (typeof value === 'string') {
    if (value.startsWith('./') && !value.includes('*')) {
      targets.add(value.slice(2))
    }

    return
  }

  if (Array.isArray(value)) {
    for (const item of value) collectExportTargets(item, targets)

    return
  }

  if (!isRecord(value)) return

  for (const item of Object.values(value)) {
    collectExportTargets(item, targets)
  }
}

export function tarballPackageProblems(options: {
  expectedName: string
  expectedVersion: string
  packageJson: PackageJsonLike
  files: string[]
}): string[] {
  const { expectedName, expectedVersion, packageJson, files } = options
  const problems: string[] = []
  const fileSet = new Set(files)

  if (packageJson.name !== expectedName) {
    problems.push(
      `package name is ${packageJson.name ?? '(missing)'}, expected ${expectedName}`,
    )
  }

  if (packageJson.version !== expectedVersion) {
    problems.push(
      `package version is ${packageJson.version ?? '(missing)'}, expected ${expectedVersion}`,
    )
  }

  if (!files.some(file => file.startsWith('dist/'))) {
    problems.push('tarball includes no dist/ file')
  }

  for (const field of DEPENDENCY_FIELDS) {
    const dependencies = packageJson[field]

    if (!dependencies) continue

    for (const [name, version] of Object.entries(dependencies)) {
      if (
        version.startsWith('workspace:') ||
        version.startsWith('catalog:') ||
        version.startsWith('file:')
      ) {
        problems.push(`${field}.${name} still uses ${version}`)
      }
    }
  }

  const exports = new Set<string>()

  if (packageJson.exports) {
    collectExportTargets(packageJson.exports, exports)
  }

  for (const target of exports) {
    if (!fileSet.has(target)) {
      problems.push(`exports target ${target} is missing from the tarball`)
    }
  }

  return problems
}

export function createUiCandidateManifest(options: {
  sourceCommit: string
  core: DemoCoreCandidate
  coreManifestSha256: string
  consumers: DemoConsumerClosure[]
  packages: DemoUiPackage[]
  lockfileSha256: string
  pnpmVersion: string
}): DemoUiCandidate {
  if (!FULL_SHA_RE.test(options.sourceCommit)) {
    throw new Error('sourceCommit must be a full 40-character SHA')
  }

  if (!SHA256_RE.test(options.coreManifestSha256)) {
    throw new Error('coreManifestSha256 must be 64 lowercase hex characters')
  }

  if (!SHA256_RE.test(options.lockfileSha256)) {
    throw new Error('lockfileSha256 must be 64 lowercase hex characters')
  }

  const packages = [...options.packages].sort((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
  )

  return {
    schema: DEMO_UI_CANDIDATE_SCHEMA,
    repository: DEMO_REPOSITORY,
    sourceCommit: options.sourceCommit,
    coreCommit: options.core.sourceCommit,
    coreManifestSha256: options.coreManifestSha256,
    consumers: [...options.consumers].sort((left, right) =>
      left.consumer < right.consumer
        ? -1
        : left.consumer > right.consumer
          ? 1
          : 0,
    ),
    packages,
    closure: unionConsumerClosure(options.consumers),
    lockfileSha256: options.lockfileSha256,
    toolchain: {
      node: process.version,
      pnpm: options.pnpmVersion,
    },
  }
}

export function expectedCorePeerRange(candidate: DemoCoreCandidate): string {
  return createExpectedPeerRange(candidate.coreVersion)
}
