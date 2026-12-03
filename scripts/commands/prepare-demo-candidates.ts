import type {
  DemoConsumerClosure,
  DemoCoreCandidate,
  DemoUiPackage,
  DemoWorkspaceDocument,
} from '../release/demo-candidates'
import type { PackageJsonLike } from '../release/workspace'

import { createHash } from 'node:crypto'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from 'node:path'
import { pathToFileURL } from 'node:url'

import { execa, execaSync } from 'execa'
import { parse, stringify } from 'yaml'

import {
  alignManifestToCore,
  collectConsumerClosures,
  coreFileOverrides,
  corePackageVersions,
  createUiCandidateManifest,
  expectedCorePeerRange,
  mergeWorkspaceOverrides,
  portableArchivePath,
  safePackageDirectory,
  tarballPackageProblems,
  unionConsumerClosure,
  validateCoreCandidate,
} from '../release/demo-candidates'
import { listWorkspacePackages } from '../release/workspace'

const PNPM_VERSION = '10.33.4'
const SKIPPED_DIRECTORIES = new Set([
  '.git',
  '.turbo',
  '.vite',
  'coverage',
  'dist',
  'node_modules',
  'temp',
])

const NON_BUILD_ROOT_DEV_DEPENDENCIES = new Set([
  '@antfu/eslint-config',
  '@baicie/release',
  '@baicie/scripts',
  '@playwright/test',
  '@stylistic/eslint-plugin',
  '@testing-library/jest-dom',
  'axe-core',
  'eslint',
  'jsdom',
  'lint-staged',
  'prettier',
  'sigstore',
  'vitepress',
])

interface CliOptions {
  root: string
  work: string
  archives: string
  out: string
  coreManifest: string
  coreArchives: string
  consumers: string[]
  consumerManifests: Map<string, string>
  sourceCommit: string
}

interface PackResult {
  filename?: string
}

interface PreparedWorkspace {
  core: DemoCoreCandidate
  coreManifestSha256: string
  consumers: DemoConsumerClosure[]
  closure: string[]
}

function readFlag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name)

  if (index === -1) return undefined

  const value = args[index + 1]

  if (!value || value.startsWith('--')) {
    throw new Error(`${name} needs a value`)
  }

  return value
}

function readFlags(args: string[], name: string): string[] {
  const values: string[] = []

  for (let index = 0; index < args.length; index += 1) {
    if (args[index] !== name) continue

    const value = args[index + 1]

    if (!value || value.startsWith('--')) {
      throw new Error(`${name} needs a value`)
    }

    values.push(value)
    index += 1
  }

  return values
}

function sha256File(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(file, 'utf8')) as T
}

function toForwardSlash(value: string): string {
  return value.replace(/\\/g, '/')
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child))

  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function assertSafeOutput(root: string, target: string, label: string): void {
  const absoluteRoot = resolve(root)
  const absoluteTarget = resolve(target)

  if (
    absoluteTarget === absoluteRoot ||
    isInside(absoluteTarget, absoluteRoot)
  ) {
    throw new Error(`${label} must not replace or contain the repository root`)
  }
}

function prepareDirectory(directory: string): void {
  if (existsSync(directory)) {
    if (!statSync(directory).isDirectory()) {
      throw new Error(`${directory} exists and is not a directory`)
    }

    if (readdirSync(directory).length > 0) {
      throw new Error(`${directory} must be empty`)
    }
  } else {
    mkdirSync(directory, { recursive: true })
  }
}

function shouldCopy(
  root: string,
  work: string,
  excluded: string[],
  source: string,
): boolean {
  if (isInside(work, source)) return false
  if (excluded.some(path => isInside(path, source))) return false

  const rel = relative(root, source)

  if (!rel) return true

  const segments = toForwardSlash(rel).split('/')

  return !segments.some(segment => SKIPPED_DIRECTORIES.has(segment))
}

function copyWorkspace(root: string, work: string, excluded: string[]): void {
  cpSync(root, work, {
    recursive: true,
    force: true,
    dereference: false,
    filter: source => shouldCopy(root, work, excluded, source),
  })
}

function walkPackageJsonFiles(root: string): string[] {
  const files: string[] = []

  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const absolute = join(directory, entry.name)

      if (entry.isDirectory()) {
        if (SKIPPED_DIRECTORIES.has(entry.name)) continue
        walk(absolute)
        continue
      }

      if (entry.isFile() && entry.name === 'package.json') {
        files.push(absolute)
      }
    }
  }

  walk(root)

  return files.sort()
}

function alignWorkspaceManifests(work: string, core: DemoCoreCandidate): void {
  const versions = corePackageVersions(core)
  const peerRange = expectedCorePeerRange(core)

  for (const file of walkPackageJsonFiles(work)) {
    const packageJson = readJson<PackageJsonLike>(file)
    const aligned = alignManifestToCore(packageJson, versions, peerRange)

    if (aligned.changed) {
      writeFileSync(file, `${JSON.stringify(aligned.packageJson, null, 2)}\n`)
    }
  }
}

/**
 * The temporary root exists to build the selected packages, not to run the
 * repository's docs, lint or release tooling. Those tools can carry peer
 * constraints unrelated to the UI closure (Vitepress currently rejects the
 * repository's React 19 types), and installing them would fail the candidate
 * for a graph it never builds.
 */
export function pruneBuildIrrelevantRootDevDependencies(
  work: string,
): string[] {
  const file = join(work, 'package.json')
  const packageJson = readJson<PackageJsonLike>(file)
  const removed: string[] = []

  for (const name of Object.keys(packageJson.devDependencies ?? {})) {
    if (!NON_BUILD_ROOT_DEV_DEPENDENCIES.has(name)) continue
    if (packageJson.devDependencies) delete packageJson.devDependencies[name]
    removed.push(name)
  }

  if (removed.length > 0) {
    writeFileSync(file, `${JSON.stringify(packageJson, null, 2)}\n`)
  }
  return removed.sort()
}

function resolveCoreArchive(
  manifestFile: string,
  coreArchives: string,
  relativeFile: string,
): string {
  const candidates = [
    resolve(dirname(manifestFile), relativeFile),
    resolve(coreArchives, relativeFile),
    resolve(coreArchives, basename(relativeFile)),
  ]

  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate
    }
  }

  throw new Error(`Core archive ${relativeFile} is missing`)
}

function installCoreArchives(
  work: string,
  manifestFile: string,
  coreArchives: string,
  core: DemoCoreCandidate,
): void {
  const destination = join(work, '.demo-candidates', 'core')
  mkdirSync(destination, { recursive: true })
  const filenames = new Set<string>()

  for (const pkg of core.packages) {
    const source = resolveCoreArchive(manifestFile, coreArchives, pkg.file)
    const filename = basename(pkg.file)

    if (filenames.has(filename)) {
      throw new Error(`Core archives contain duplicate filename ${filename}`)
    }

    filenames.add(filename)

    if (sha256File(source) !== pkg.sha256) {
      throw new Error(
        `${pkg.name}: Core archive digest does not match the manifest`,
      )
    }

    copyFileSync(source, join(destination, filename))

    if (pkg.name.startsWith('@zeus-js/compiler-native-')) {
      const extracted = join(
        work,
        '.demo-candidates',
        'core',
        'extracted',
        safePackageDirectory(pkg.name),
      )
      rmSync(extracted, { recursive: true, force: true })
      mkdirSync(extracted, { recursive: true })
      execaSync('tar', [
        '-xzf',
        source,
        '-C',
        extracted,
        '--strip-components=1',
      ])
      const installed = readJson<PackageJsonLike>(
        join(extracted, 'package.json'),
      )
      if (installed.name !== pkg.name || installed.version !== pkg.version) {
        throw new Error(
          `${pkg.name}: extracted candidate manifest is ${installed.name}@${installed.version}`,
        )
      }
    }
  }
}

function updateWorkspaceOverrides(work: string, core: DemoCoreCandidate): void {
  const file = join(work, 'pnpm-workspace.yaml')
  const document = parse(readFileSync(file, 'utf8')) as DemoWorkspaceDocument
  const updated = mergeWorkspaceOverrides(
    document,
    coreFileOverrides(core, '.demo-candidates/core'),
  )

  writeFileSync(file, stringify(updated))
}

function parseConsumerManifests(
  root: string,
  work: string,
  requestedConsumers: string[],
  values: string[],
): Record<string, PackageJsonLike> {
  const selected = new Set(requestedConsumers)
  const manifests: Record<string, PackageJsonLike> = {}

  for (const value of values) {
    const index = value.indexOf('=')

    if (index <= 0 || index === value.length - 1) {
      throw new Error(
        `--consumer-manifest must be name=/path/to/package.json, got ${value}`,
      )
    }

    const name = value.slice(0, index)
    const manifestPath = resolve(root, value.slice(index + 1))

    if (selected.size > 0 && !selected.has(name)) continue

    if (!existsSync(manifestPath)) {
      throw new Error(`${name} manifest is missing: ${manifestPath}`)
    }

    manifests[name] = readJson<PackageJsonLike>(manifestPath)
    selected.delete(name)
  }

  for (const name of selected) {
    const fallback = join(work, 'apps', name, 'package.json')

    if (!existsSync(fallback)) {
      throw new Error(
        `${name} needs --consumer-manifest ${name}=<package.json>`,
      )
    }

    manifests[name] = readJson<PackageJsonLike>(fallback)
  }

  if (Object.keys(manifests).length === 0) {
    throw new Error('at least one consumer is required')
  }

  return manifests
}

function assertPnpmVersion(actual: string): void {
  if (actual.trim() !== PNPM_VERSION) {
    throw new Error(
      `Demo candidates require pnpm ${PNPM_VERSION}; found ${actual.trim()}`,
    )
  }
}

async function installCandidates(
  work: string,
  closure: string[],
): Promise<void> {
  const version = await execa('pnpm', ['--version'])
  assertPnpmVersion(version.stdout)
  const filters = [
    '--filter',
    '.',
    ...closure.flatMap(name => ['--filter', `${name}...`]),
  ]

  await execa(
    'pnpm',
    [
      'install',
      '--lockfile-only',
      '--no-frozen-lockfile',
      '--ignore-scripts',
      '--strict-peer-dependencies',
    ],
    {
      cwd: work,
      stdio: 'inherit',
      env: {
        SKIP_INSTALL_SIMPLE_GIT_HOOKS: '1',
      },
    },
  )

  /*
   * `--lockfile-only` can leave optional `file:` edges linked directly to the
   * tarball instead of an unpacked package. The lockfile is the artefact we
   * need; any node_modules it touched is not. Starting the frozen install
   * without that partial tree produces the normal package links.
   */
  rmSync(join(work, 'node_modules'), { recursive: true, force: true })

  await execa(
    'pnpm',
    [
      'install',
      '--frozen-lockfile',
      '--force',
      '--strict-peer-dependencies',
      ...filters,
    ],
    {
      cwd: work,
      stdio: 'inherit',
      env: {
        SKIP_INSTALL_SIMPLE_GIT_HOOKS: '1',
      },
    },
  )
}

function parsePackOutput(stdout: string): PackResult[] {
  const trimmed = stdout.trim()

  if (!trimmed) return []

  const parsed = JSON.parse(trimmed) as unknown

  return Array.isArray(parsed)
    ? (parsed as PackResult[])
    : [parsed as PackResult]
}

function tarballFiles(tarball: string): string[] {
  const result = execaSync('tar', ['-tzf', tarball])

  return result.stdout
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => line.replace(/^package\//, ''))
    .filter(line => line !== '')
}

function tarballPackageJson(tarball: string): PackageJsonLike {
  const result = execaSync('tar', ['-xOf', tarball, 'package/package.json'])

  return JSON.parse(result.stdout) as PackageJsonLike
}

async function buildSelectedClosure(
  work: string,
  closure: string[],
): Promise<void> {
  if (closure.length === 0) {
    throw new Error('the selected consumers have an empty UI closure')
  }

  await execa(
    'pnpm',
    [
      'exec',
      'tsx',
      'scripts/commands/build.ts',
      '--exact',
      closure.join(','),
      '--force',
    ],
    {
      cwd: work,
      stdio: 'inherit',
    },
  )
}

async function packClosure(options: {
  work: string
  archives: string
  out: string
  closure: string[]
  sourceCommit: string
}): Promise<DemoUiPackage[]> {
  const packages = listWorkspacePackages(options.work)
  const byName = new Map(packages.map(pkg => [pkg.name, pkg]))
  const archiveDirectory = resolve(options.archives)

  mkdirSync(archiveDirectory, { recursive: true })

  const result: DemoUiPackage[] = []

  for (const name of options.closure) {
    const pkg = byName.get(name)

    if (!pkg) {
      throw new Error(`closure package ${name} is not in the workspace`)
    }

    if (pkg.isPrivate) {
      throw new Error(`closure package ${name} is private and cannot be packed`)
    }

    const packed = await execa(
      'pnpm',
      ['pack', '--pack-destination', archiveDirectory, '--json'],
      {
        cwd: pkg.dir,
      },
    )
    const results = parsePackOutput(packed.stdout)
    const filename = results[0]?.filename

    if (!filename) {
      throw new Error(`${name}: pnpm pack returned no filename`)
    }

    const tarball = isAbsolute(filename)
      ? filename
      : resolve(archiveDirectory, basename(filename))

    if (!existsSync(tarball)) {
      throw new Error(`${name}: packed tarball is missing: ${tarball}`)
    }

    const files = tarballFiles(tarball)
    const packedJson = tarballPackageJson(tarball)
    const problems = tarballPackageProblems({
      expectedName: name,
      expectedVersion: pkg.version,
      packageJson: packedJson,
      files,
    })

    if (problems.length > 0) {
      throw new Error(`${name}: ${problems.join('; ')}`)
    }

    const file = portableArchivePath(options.out, tarball)

    result.push({
      name,
      version: pkg.version,
      repository: 'baicie/zeus-ui',
      commit: options.sourceCommit,
      file,
      sha256: sha256File(tarball),
    })
  }

  return result
}

function sourceCommitFor(root: string, override?: string): string {
  if (override) {
    if (!/^[0-9a-f]{40}$/.test(override)) {
      throw new Error('--source-commit must be a full 40-character SHA')
    }

    return override
  }

  const result = execaSync('git', ['rev-parse', 'HEAD'], { cwd: root })
  const commit = result.stdout.trim()

  if (!/^[0-9a-f]{40}$/.test(commit)) {
    throw new Error('could not resolve the UI source commit')
  }

  return commit
}

function parseOptions(args: string[]): CliOptions {
  const root = process.cwd()
  const work = readFlag(args, '--work')
  const archives = readFlag(args, '--archives')
  const out = readFlag(args, '--out')
  const coreManifest = readFlag(args, '--core-manifest')
  const coreArchives = readFlag(args, '--core-archives')

  if (!work || !archives || !out || !coreManifest || !coreArchives) {
    throw new Error(
      'usage: prepare-demo-candidates.ts --core-manifest <json> ' +
        '--core-archives <dir> --consumer-manifest admin=<json> ' +
        '--consumer-manifest ai=<json> --archives <dir> --out <json> ' +
        '--work <empty-dir> [--consumers admin,ai] [--source-commit <sha>]',
    )
  }

  const manifestValues = readFlags(args, '--consumer-manifest')
  const requested = readFlag(args, '--consumers')
  const consumerManifests = new Map<string, string>()

  for (const value of manifestValues) {
    const index = value.indexOf('=')

    if (index <= 0 || index === value.length - 1) {
      throw new Error(
        `--consumer-manifest must be name=/path/to/package.json, got ${value}`,
      )
    }

    consumerManifests.set(value.slice(0, index), value.slice(index + 1))
  }

  const absoluteWork = resolve(root, work)
  const absoluteArchives = resolve(root, archives)
  const absoluteOut = resolve(root, out)

  assertSafeOutput(root, absoluteWork, '--work')
  assertSafeOutput(root, absoluteArchives, '--archives')
  assertSafeOutput(root, absoluteOut, '--out')

  if (isInside(absoluteArchives, absoluteOut)) {
    throw new Error('--out must not be inside --archives')
  }

  prepareDirectory(absoluteWork)

  return {
    root,
    work: absoluteWork,
    archives: absoluteArchives,
    out: absoluteOut,
    coreManifest: resolve(root, coreManifest),
    coreArchives: resolve(root, coreArchives),
    consumers: requested
      ? requested
          .split(',')
          .map(value => value.trim())
          .filter(Boolean)
      : [],
    consumerManifests,
    sourceCommit: sourceCommitFor(root, readFlag(args, '--source-commit')),
  }
}

async function prepare(options: CliOptions): Promise<PreparedWorkspace> {
  const coreManifestBytes = readFileSync(options.coreManifest)
  const core = validateCoreCandidate(
    JSON.parse(coreManifestBytes.toString('utf8')) as unknown,
  )
  const coreManifestSha256 = createHash('sha256')
    .update(coreManifestBytes)
    .digest('hex')

  copyWorkspace(options.root, options.work, [options.archives, options.out])
  installCoreArchives(
    options.work,
    options.coreManifest,
    options.coreArchives,
    core,
  )
  updateWorkspaceOverrides(options.work, core)
  alignWorkspaceManifests(options.work, core)
  pruneBuildIrrelevantRootDevDependencies(options.work)

  const manifestValues = [...options.consumerManifests].map(
    ([name, path]) => `${name}=${path}`,
  )
  const consumerManifests = parseConsumerManifests(
    options.root,
    options.work,
    options.consumers,
    manifestValues,
  )
  const consumers = collectConsumerClosures(
    listWorkspacePackages(options.work),
    consumerManifests,
  )
  const closure = unionConsumerClosure(consumers)

  await installCandidates(options.work, closure)

  return {
    core,
    coreManifestSha256,
    consumers,
    closure,
  }
}

async function main(): Promise<void> {
  const options = parseOptions(process.argv.slice(2))
  const prepared = await prepare(options)
  const closure = prepared.closure

  await buildSelectedClosure(options.work, closure)

  if (existsSync(options.archives)) {
    rmSync(options.archives, { recursive: true, force: true })
  }

  mkdirSync(options.archives, { recursive: true })

  const packages = await packClosure({
    work: options.work,
    archives: options.archives,
    out: options.out,
    closure,
    sourceCommit: options.sourceCommit,
  })
  const lockfile = join(options.work, 'pnpm-lock.yaml')
  const pnpm = await execa('pnpm', ['--version'])
  const manifest = createUiCandidateManifest({
    sourceCommit: options.sourceCommit,
    core: prepared.core,
    coreManifestSha256: prepared.coreManifestSha256,
    consumers: prepared.consumers,
    packages,
    lockfileSha256: sha256File(lockfile),
    pnpmVersion: pnpm.stdout.trim(),
  })

  mkdirSync(dirname(options.out), { recursive: true })
  writeFileSync(options.out, `${JSON.stringify(manifest, null, 2)}\n`)

  console.log(
    `UI demo candidate: ${manifest.packages.length} packages, ` +
      `${manifest.consumers.length} consumers`,
  )
  console.log(`  work:     ${options.work}`)
  console.log(`  archives: ${options.archives}`)
  console.log(`  manifest: ${options.out}`)
}

const entryPath = process.argv[1]

if (entryPath && import.meta.url === pathToFileURL(entryPath).href) {
  main().catch(error => {
    console.error((error as Error).message)
    process.exit(1)
  })
}
