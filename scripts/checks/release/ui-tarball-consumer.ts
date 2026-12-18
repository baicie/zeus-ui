/**
 * UI tarball 隔离消费项目浏览器验证（设计 §05-B）—— 纯逻辑与安全边界。
 *
 * 这个模块不启动浏览器、不执行 pack/install：它把"临时目录必须落在仓库外"、
 * "tar 条目不能路径逃逸"、"tarball 摘要必须存在且一致"、"依赖闭包缺 tarball
 * 必须阻断"这些判定做成可单测的纯函数。真正的 pack / npm install / Vite build /
 * Playwright 编排在 `check-ui-tarball-browser.ts`。
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from 'node:path'

export interface PackageManifest {
  name: string
  version: string
  type?: string
  private?: boolean
  exports?: Record<string, ExportTarget>
  dependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  peerDependenciesMeta?: Record<string, { optional?: boolean }>
  publishConfig?: { access?: string; provenance?: boolean }
}

export type ExportTarget = string | Record<string, unknown>

export interface CandidateTarball {
  file: string
  manifest: PackageManifest
}

export interface Requirement {
  name: string
  range: string
  requiredBy: string
}

export interface MissingRequirement extends Requirement {}

export interface ClosureResult {
  /** 需要从当前仓库打包的 workspace 包名（含根与递归依赖）。 */
  workspaceNeeded: string[]
  /** 从候选目录选中的 Core tarball（含传递依赖）。 */
  candidates: CandidateTarball[]
  /** 缺失的必需依赖（Core 候选或未打包的工作区依赖）。 */
  missing: MissingRequirement[]
  /** 版本冲突、workspace 版本不满足范围等硬错误。 */
  errors: string[]
}

export interface IsolatedWorkspace {
  root: string
  consumer: string
  tarballs: string
  verify: string
  /** mkdtemp 创建时的父目录（记录值，删除时用它而不是临场推导）。 */
  tempBase: string
  /** mkdtemp 创建时使用的前缀；删除时校验目标 basename 仍以它开头且带随机后缀。 */
  prefix: string
}

export interface TarballDigest {
  sha256: string
  integrity: string
  bytes: number
}

export interface ExportInspection {
  errors: string[]
  entries: string[]
  jsFiles: string[]
  typeFiles: string[]
  cssFiles: string[]
  schemaFiles: string[]
}

const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9a-z.-]+)?(?:\+[0-9a-z.-]+)?$/i
const DEFAULT_WORKSPACE_PREFIX = 'zeus-ui-tarball-browser-'

/** `child` 严格位于 `parent` 之内（不含相等与 `..` 逃逸）。 */
export function isPathInside(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child))
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

export function assertPathInside(
  parent: string,
  child: string,
  label = 'path',
): string {
  if (!isPathInside(parent, child)) {
    throw new Error(`${label} escapes ${resolve(parent)}: ${resolve(child)}`)
  }
  return resolve(child)
}

/** 隔离目录必须位于仓库外（含仓库自身与符号链接解析后的真实路径）。 */
export function assertOutsideRoot(
  repoRoot: string,
  dir: string,
  label = 'isolated directory',
): string {
  const root = resolve(repoRoot)
  const target = resolve(dir)
  if (target === root || isPathInside(root, target)) {
    throw new Error(`${label} must be outside the repository: ${target}`)
  }
  try {
    const realRoot = realpathSync(root)
    const realTarget = realpathSync(target)
    if (realTarget === realRoot || isPathInside(realRoot, realTarget)) {
      throw new Error(`${label} resolves inside the repository: ${realTarget}`)
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  return target
}

export function createIsolatedWorkspace(
  repoRoot: string,
  options: { prefix?: string; tempRoot?: string } = {},
): IsolatedWorkspace {
  const base = resolve(options.tempRoot ?? tmpdir())
  if (base === resolve(repoRoot) || isPathInside(repoRoot, base)) {
    throw new Error(`temp root must be outside the repository: ${base}`)
  }
  const prefix = options.prefix ?? DEFAULT_WORKSPACE_PREFIX
  const root = mkdtempSync(join(base, prefix))
  assertOutsideRoot(repoRoot, root)
  const consumer = join(root, 'consumer')
  const tarballs = join(root, 'tarballs')
  const verify = join(root, 'verify')
  mkdirSync(consumer)
  mkdirSync(tarballs)
  mkdirSync(verify)
  return { root, consumer, tarballs, verify, tempBase: base, prefix }
}

/**
 * 删除临时目录前的护栏：只允许删除本次 `mkdtempSync` 创建的专用根。
 *
 * 不使用 `dirname(workspace.root)` 现场推导出的宽泛基座，而是校验创建时记录的
 * `tempBase` 与 `prefix`：目标必须是该 `tempBase` 的直接子目录（父目录一致）、
 * basename 仍以创建前缀开头且带有 mkdtemp 随机后缀，并且整个基座在仓库外。
 */
export function assertSafeWorkspaceRemoval(
  workspace: IsolatedWorkspace,
  options: { repoRoot: string },
): void {
  const target = resolve(workspace.root)
  const repoRoot = resolve(options.repoRoot)
  const tempBase = resolve(workspace.tempBase)
  if (target === repoRoot || isPathInside(repoRoot, target)) {
    throw new Error(
      `refusing to remove a path inside the repository: ${target}`,
    )
  }
  if (tempBase === repoRoot || isPathInside(repoRoot, tempBase)) {
    throw new Error(
      `refusing to remove a workspace whose recorded temp base is inside the repository: ${tempBase}`,
    )
  }
  if (dirname(target) !== tempBase) {
    throw new Error(
      `refusing to remove a directory that is not a direct child of its recorded mkdtemp base: ${target}`,
    )
  }
  const name = basename(target)
  if (
    !workspace.prefix ||
    !name.startsWith(workspace.prefix) ||
    name.length <= workspace.prefix.length
  ) {
    throw new Error(
      `refusing to remove a directory that is not a dedicated mkdtemp root: ${target}`,
    )
  }
}

export function removeIsolatedWorkspace(
  workspace: IsolatedWorkspace,
  options: { repoRoot: string },
): void {
  assertSafeWorkspaceRemoval(workspace, options)
  rmSync(workspace.root, { recursive: true, force: true })
}

/** 校验单个 tar 条目：拒绝绝对路径、`..`、反斜杠、NUL 与包前缀之外的文件。 */
export function validateTarEntryPath(
  entry: string,
  prefix = 'package/',
): string[] {
  const errors: string[] = []
  if (!entry || entry.trim() === '') return ['empty tar entry']
  if (entry.includes('\0')) errors.push(`tar entry contains NUL: ${entry}`)
  if (entry.includes('\\')) errors.push(`tar entry uses backslashes: ${entry}`)
  if (isAbsolute(entry) || entry.startsWith('/')) {
    errors.push(`tar entry is absolute: ${entry}`)
  }
  if (entry.split('/').includes('..')) {
    errors.push(`tar entry escapes package root: ${entry}`)
  }
  if (entry !== 'package' && !entry.startsWith(prefix)) {
    errors.push(`tar entry is outside ${prefix}: ${entry}`)
  }
  return errors
}

/** UI 包 tarball 只允许 package.json / README / LICENSE 与 dist/。 */
export function validateTarballEntries(entries: string[]): string[] {
  const errors: string[] = []
  if (entries.length === 0) errors.push('tarball file list is empty')
  for (const entry of entries) errors.push(...validateTarEntryPath(entry))
  if (!entries.includes('package/package.json')) {
    errors.push('tarball is missing package/package.json')
  }
  for (const entry of entries) {
    if (entry.endsWith('/')) continue
    if (
      entry === 'package/package.json' ||
      entry === 'package/README.md' ||
      entry === 'package/LICENSE' ||
      entry.startsWith('package/dist/')
    ) {
      continue
    }
    errors.push(`tarball ships unexpected file: ${entry}`)
  }
  return errors
}

/** Core 候选 tarball 不套用 UI 白名单，但同样拒绝路径逃逸并必须有清单。 */
export function validateCandidateTarballEntries(entries: string[]): string[] {
  const errors: string[] = []
  if (entries.length === 0) errors.push('candidate tarball file list is empty')
  for (const entry of entries) errors.push(...validateTarEntryPath(entry))
  if (!entries.includes('package/package.json')) {
    errors.push('candidate tarball is missing package/package.json')
  }
  return errors
}

/** 把 `./dist/index.js` 之类的 exports 目标安全映射到 tar 条目路径。 */
export function safePackageFile(target: string): string | undefined {
  if (!target.startsWith('./')) return undefined
  const rel = target.slice(2)
  if (rel === '' || rel.includes('\\') || isAbsolute(rel)) return undefined
  const segments = rel.split('/')
  if (
    segments.some(
      segment => segment === '' || segment === '.' || segment === '..',
    )
  ) {
    return undefined
  }
  return `package/${rel}`
}

export function validatePackedManifest(
  manifest: PackageManifest,
  options: { requirePublishPolicy?: boolean } = {},
): string[] {
  const errors: string[] = []
  const label = manifest.name || 'packed package'
  if (!manifest.name) errors.push('packed manifest has no name')
  if (!manifest.version || !SEMVER_PATTERN.test(manifest.version)) {
    errors.push(`${label}: invalid version ${JSON.stringify(manifest.version)}`)
  }
  if (manifest.type !== 'module') {
    errors.push(`${label}: packed manifest is not an ES module`)
  }
  if (manifest.private === true) {
    errors.push(`${label}: packed manifest is private`)
  }
  if (JSON.stringify(manifest).includes('workspace:')) {
    errors.push(`${label}: packed manifest leaks workspace: ranges`)
  }
  if (!manifest.exports || Object.keys(manifest.exports).length === 0) {
    errors.push(`${label}: packed manifest has no exports`)
  }
  if (options.requirePublishPolicy) {
    if (manifest.publishConfig?.access !== 'public') {
      errors.push(`${label}: publishConfig.access must be public`)
    }
    if (manifest.publishConfig?.provenance !== true) {
      errors.push(`${label}: publishConfig.provenance must be true`)
    }
  }
  return errors
}

export function validateCssFile(
  path: string,
  content: string | undefined,
): string[] {
  if (content === undefined) return [`${path}: CSS file is missing`]
  if (content.trim() === '') return [`${path}: CSS file is empty`]
  if (!content.includes('{') && !content.includes('@import')) {
    return [`${path}: does not look like CSS`]
  }
  return []
}

export function validateComponentsSchema(
  path: string,
  content: string | undefined,
): string[] {
  if (content === undefined) return [`${path}: schema file is missing`]
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    return [`${path}: schema is not valid JSON`]
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return [`${path}: schema must be an object`]
  }
  const record = parsed as Record<string, unknown>
  const errors: string[] = []
  if (typeof record.schemaVersion !== 'number') {
    errors.push(`${path}: schemaVersion must be a number`)
  }
  const components = record.components
  if (!Array.isArray(components) || components.length === 0) {
    errors.push(`${path}: components must be a non-empty array`)
    return errors
  }
  components.forEach((component, index) => {
    if (typeof component !== 'object' || component === null) {
      errors.push(`${path}: components[${index}] must be an object`)
      return
    }
    const tag = (component as Record<string, unknown>).tag
    if (typeof tag !== 'string' || !tag.startsWith('zw-')) {
      errors.push(`${path}: components[${index}].tag must start with zw-`)
    }
  })
  return errors
}

export function validateCustomElementsManifest(
  path: string,
  content: string | undefined,
): string[] {
  if (content === undefined)
    return [`${path}: custom elements manifest is missing`]
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    return [`${path}: custom elements manifest is not valid JSON`]
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return [`${path}: custom elements manifest must be an object`]
  }
  const record = parsed as Record<string, unknown>
  const errors: string[] = []
  if (
    typeof record.schemaVersion !== 'string' &&
    typeof record.schemaVersion !== 'number'
  ) {
    errors.push(`${path}: schemaVersion is missing`)
  }
  if (!Array.isArray(record.modules) || record.modules.length === 0) {
    errors.push(`${path}: modules must be a non-empty array`)
  }
  return errors
}

function flattenExportTarget(target: unknown): string[] {
  if (typeof target === 'string') return [target]
  if (target && typeof target === 'object') {
    return Object.values(target as Record<string, unknown>).flatMap(
      flattenExportTarget,
    )
  }
  return []
}

/**
 * 逐条校验 exports：目标路径必须安全、在 tarball 清单里真实存在，
 * CSS 非空且像 CSS，schema JSON 结构有效。
 */
export function inspectExports(
  manifest: PackageManifest,
  tarEntries: string[],
  readText: (tarPath: string) => string | undefined,
): ExportInspection {
  const errors: string[] = []
  const result: ExportInspection = {
    errors,
    entries: [],
    jsFiles: [],
    typeFiles: [],
    cssFiles: [],
    schemaFiles: [],
  }
  const known = new Set(tarEntries)
  const inspectFile = (specifier: string, tarPath: string): void => {
    const isJs = tarPath.endsWith('.js') || tarPath.endsWith('.mjs')
    const isCss = tarPath.endsWith('.css')
    const isSchema =
      tarPath.endsWith('/zeus.components.json') ||
      tarPath.endsWith('/custom-elements.json')
    const isTypes = tarPath.endsWith('.d.ts')
    if (isTypes && !result.typeFiles.includes(tarPath)) {
      result.typeFiles.push(tarPath)
    }
    if (isJs && !result.jsFiles.includes(tarPath)) {
      result.jsFiles.push(tarPath)
      const content = readText(tarPath)
      if (content === undefined || content.trim() === '') {
        errors.push(
          `${manifest.name}: export ${specifier} target is empty: ${tarPath}`,
        )
      } else if (content.trimStart().startsWith('<!')) {
        errors.push(
          `${manifest.name}: export ${specifier} target is not JavaScript: ${tarPath}`,
        )
      }
    }
    if (isCss && !result.cssFiles.includes(tarPath)) {
      result.cssFiles.push(tarPath)
      errors.push(...validateCssFile(tarPath, readText(tarPath)))
    }
    if (isSchema && !result.schemaFiles.includes(tarPath)) {
      result.schemaFiles.push(tarPath)
      const content = readText(tarPath)
      if (tarPath.endsWith('/zeus.components.json')) {
        errors.push(...validateComponentsSchema(tarPath, content))
      } else {
        errors.push(...validateCustomElementsManifest(tarPath, content))
      }
    }
  }
  for (const [specifier, target] of Object.entries(manifest.exports ?? {})) {
    result.entries.push(specifier)
    const paths = flattenExportTarget(target)
    const wildcard = specifier.includes('*')
    if (paths.length === 0) {
      errors.push(`${manifest.name}: export ${specifier} has no target`)
      continue
    }
    for (const path of paths) {
      const tarPath = safePackageFile(path)
      if (!tarPath) {
        errors.push(
          `${manifest.name}: export ${specifier} has unsafe path ${JSON.stringify(path)}`,
        )
        continue
      }
      if (wildcard || tarPath.includes('*')) {
        if (!wildcard || !tarPath.includes('*')) {
          errors.push(
            `${manifest.name}: export ${specifier} mixes wildcard and static targets: ${path}`,
          )
          continue
        }
        const pattern = new RegExp(
          `^${tarPath
            .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
            .replace(/\*/g, '.+')}$`,
        )
        const matches = tarEntries.filter(
          entry => !entry.endsWith('/') && pattern.test(entry),
        )
        if (matches.length === 0) {
          errors.push(
            `${manifest.name}: export ${specifier} target is missing from tarball: ${path}`,
          )
          continue
        }
        for (const match of matches) inspectFile(specifier, match)
        continue
      }
      if (!known.has(tarPath)) {
        errors.push(
          `${manifest.name}: export ${specifier} target is missing from tarball: ${path}`,
        )
        continue
      }
      inspectFile(specifier, tarPath)
    }
  }
  return result
}

export function computeTarballDigest(bytes: Uint8Array): TarballDigest {
  return {
    sha256: createHash('sha256').update(bytes).digest('hex'),
    integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}`,
    bytes: bytes.byteLength,
  }
}

/**
 * 摘要缺失或与预期不符都必须失败。"缺摘要"本身是一种阻断，而不是跳过校验。
 */
export function validateTarballDigest(
  digest: Partial<TarballDigest> | undefined,
  expected: { sha256?: string; integrity?: string } = {},
): string[] {
  const errors: string[] = []
  const validSha256 =
    typeof digest?.sha256 === 'string' && /^[0-9a-f]{64}$/.test(digest.sha256)
  const validIntegrity =
    typeof digest?.integrity === 'string' &&
    digest.integrity.startsWith('sha512-') &&
    digest.integrity.length > 'sha512-'.length
  const validBytes = typeof digest?.bytes === 'number' && digest.bytes > 0
  if (!validSha256 || !validIntegrity || !validBytes) {
    errors.push('tarball digest is missing or incomplete')
  }
  if (expected.sha256 !== undefined) {
    if (!/^[0-9a-f]{64}$/i.test(expected.sha256)) {
      errors.push('expected sha256 digest is missing or invalid')
    } else if (
      validSha256 &&
      digest!.sha256 !== expected.sha256.toLowerCase()
    ) {
      errors.push(
        `tarball sha256 mismatch: expected ${expected.sha256.toLowerCase()} got ${digest!.sha256}`,
      )
    }
  }
  if (expected.integrity !== undefined) {
    if (!expected.integrity.startsWith('sha512-')) {
      errors.push('expected integrity digest is missing or invalid')
    } else if (validIntegrity && digest!.integrity !== expected.integrity) {
      errors.push('tarball sha512 integrity mismatch')
    }
  }
  return errors
}

interface ParsedVersion {
  major: number
  minor: number
  patch: number
  prerelease: string[]
}

export function parseVersion(value: string): ParsedVersion | undefined {
  const match =
    /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
      value.trim(),
    )
  if (!match) return undefined
  return {
    major: Number(match[1]),
    minor: Number(match[2] ?? 0),
    patch: Number(match[3] ?? 0),
    prerelease: match[4] ? match[4].split('.') : [],
  }
}

function compareVersions(a: ParsedVersion, b: ParsedVersion): number {
  for (const key of ['major', 'minor', 'patch'] as const) {
    if (a[key] !== b[key]) return a[key] - b[key]
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0
  if (a.prerelease.length === 0) return 1
  if (b.prerelease.length === 0) return -1
  const length = Math.max(a.prerelease.length, b.prerelease.length)
  for (let index = 0; index < length; index++) {
    const left = a.prerelease[index]
    const right = b.prerelease[index]
    if (left === undefined) return -1
    if (right === undefined) return 1
    if (left === right) continue
    const leftNumeric = /^\d+$/.test(left)
    const rightNumeric = /^\d+$/.test(right)
    if (leftNumeric && rightNumeric) return Number(left) - Number(right)
    if (leftNumeric) return -1
    if (rightNumeric) return 1
    return left < right ? -1 : 1
  }
  return 0
}

function matchesComparator(version: string, comparator: string): boolean {
  const parsed = parseVersion(version)
  if (!parsed) return false
  const text = comparator.trim()
  if (text === '*' || text === 'x') return true
  const operators = ['>=', '<=', '>', '<', '^', '~'] as const
  const operator = operators.find(candidate => text.startsWith(candidate)) ?? ''
  const targetText = operator ? text.slice(operator.length).trim() : text
  const target = parseVersion(targetText)
  if (!target) return false
  const order = compareVersions(parsed, target)
  switch (operator) {
    case '':
      return order === 0
    case '>=':
      return order >= 0
    case '>':
      return order > 0
    case '<=':
      return order <= 0
    case '<':
      return order < 0
    case '~':
      return (
        order >= 0 &&
        parsed.major === target.major &&
        parsed.minor === target.minor
      )
    case '^':
      if (order < 0) return false
      if (target.major > 0) return parsed.major === target.major
      if (target.minor > 0) {
        return parsed.major === 0 && parsed.minor === target.minor
      }
      return (
        parsed.major === 0 &&
        parsed.minor === 0 &&
        parsed.patch === target.patch
      )
  }
}

/**
 * 工作区依赖钉的是精确版本（含 prerelease），这里实现该子集：
 * 精确、`^`、`~`、`>`/`>=`/`<`/`<=`、`||`。不支持的不匹配即视为未满足。
 */
export function satisfiesVersion(version: string, range: string): boolean {
  const text = range.trim()
  if (!text) return false
  if (text === '*' || text === 'latest') return true
  return text
    .split('||')
    .map(part => part.trim())
    .filter(Boolean)
    .some(part => matchesComparator(version, part))
}

export function requirementsOf(manifest: PackageManifest): Requirement[] {
  const required: Requirement[] = []
  for (const [name, range] of Object.entries(manifest.dependencies ?? {})) {
    required.push({ name, range, requiredBy: manifest.name })
  }
  for (const [name, range] of Object.entries(manifest.peerDependencies ?? {})) {
    if (manifest.peerDependenciesMeta?.[name]?.optional) continue
    required.push({ name, range, requiredBy: manifest.name })
  }
  return required
}

/**
 * 在真正执行 pack/install 前，把目标包及其传递依赖解析成：
 * - 必须从仓库打包的 workspace 包；
 * - 必须由 `--core-tarballs` 提供的 Core tarball；
 * - 缺失项（阻断原因）。
 */
export function resolveDependencyClosure(input: {
  roots: string[]
  workspace: Map<string, PackageManifest>
  candidates: CandidateTarball[]
}): ClosureResult {
  const workspaceNeeded: string[] = []
  const selected = new Map<string, CandidateTarball>()
  const missing: MissingRequirement[] = []
  const errors: string[] = []
  const queue: PackageManifest[] = []
  const seenRequirements = new Set<string>()
  const byName = new Map<string, CandidateTarball[]>()

  const sortedCandidates = [...input.candidates].sort((a, b) => {
    const left = parseVersion(a.manifest.version)
    const right = parseVersion(b.manifest.version)
    if (left && right) {
      const order = compareVersions(right, left)
      if (order !== 0) return order
    }
    return a.file.localeCompare(b.file)
  })
  for (const candidate of sortedCandidates) {
    const list = byName.get(candidate.manifest.name) ?? []
    list.push(candidate)
    byName.set(candidate.manifest.name, list)
  }

  for (const root of input.roots) {
    const manifest = input.workspace.get(root)
    if (!manifest) {
      errors.push(`root package ${root} is not in the workspace`)
      continue
    }
    if (!workspaceNeeded.includes(root)) {
      workspaceNeeded.push(root)
      queue.push(manifest)
    }
  }

  while (queue.length > 0) {
    const manifest = queue.shift()!
    for (const requirement of requirementsOf(manifest)) {
      const key = `${manifest.name} -> ${requirement.name}@${requirement.range}`
      if (seenRequirements.has(key)) continue
      seenRequirements.add(key)

      const workspaceManifest = input.workspace.get(requirement.name)
      if (workspaceManifest) {
        if (
          !requirement.range.startsWith('workspace:') &&
          !satisfiesVersion(workspaceManifest.version, requirement.range)
        ) {
          errors.push(
            `${manifest.name}: requires ${requirement.name}@${requirement.range}, workspace has ${workspaceManifest.version}`,
          )
          continue
        }
        if (!workspaceNeeded.includes(requirement.name)) {
          workspaceNeeded.push(requirement.name)
          queue.push(workspaceManifest)
        }
        continue
      }

      const match = (byName.get(requirement.name) ?? []).find(candidate =>
        satisfiesVersion(candidate.manifest.version, requirement.range),
      )
      if (!match) {
        missing.push(requirement)
        continue
      }
      const existing = selected.get(requirement.name)
      if (existing && existing.manifest.version !== match.manifest.version) {
        errors.push(
          `conflicting versions for ${requirement.name}: ${existing.manifest.version} and ${match.manifest.version}`,
        )
        continue
      }
      if (!existing) {
        selected.set(requirement.name, match)
        queue.push(match.manifest)
      }
    }
  }

  return {
    workspaceNeeded,
    candidates: [...selected.values()],
    missing,
    errors,
  }
}

export function formatMissingRequirements(
  missing: MissingRequirement[],
): string[] {
  return missing.map(
    item => `${item.name}@${item.range} (required by ${item.requiredBy})`,
  )
}

/** 校验所有条目路径后才解压；输出目录必须位于验证根目录内。 */
export function extractTarballSafely(
  tarball: string,
  entries: string[],
  verifyRoot: string,
  slug: string,
): string {
  for (const entry of entries) {
    const errors = validateTarEntryPath(entry)
    if (errors.length > 0) {
      throw new Error(`refusing to extract ${tarball}: ${errors.join('; ')}`)
    }
  }
  const safeSlug = slug.replace(/[^\w.-]+/g, '-')
  const target = assertPathInside(
    verifyRoot,
    join(verifyRoot, safeSlug),
    'tarball extraction directory',
  )
  mkdirSync(target, { recursive: true })
  execFileSync('tar', ['-xzf', tarball, '-C', target, '--strip-components=1'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return target
}

/** 报告只允许写入 `<repo>/temp/**`，避免 `--report` 把文件写到仓库外。 */
export function resolveReportPath(repoRoot: string, requested: string): string {
  const tempRoot = resolve(repoRoot, 'temp')
  const target = resolve(repoRoot, requested)
  if (!isPathInside(tempRoot, target)) {
    throw new Error(`report path must stay inside ${tempRoot}: ${requested}`)
  }
  return target
}

const LOCAL_URL_PATTERN =
  /(?:https?:\/\/)?(?:127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1\]):\d+/g
const TEMP_PATH_PATTERN =
  /(?:\/private)?\/(?:var\/folders|tmp|var\/tmp)\/[^\s"'`)\]},;:]+/g
const HOME_PATH_PATTERN = /\/(?:users|home)\/[\w.-]+\/[^\s"'`)\]},;:]+/gi
const WINDOWS_PATH_PATTERN = /[a-z]:\\[^\s"'`)\]},;:]+/gi

/**
 * 报告脱敏：去掉记录的绝对根（仓库、os.tmpdir、本次临时工作区）、
 * 其他临时/主目录绝对路径，以及带随机本机端口的本地 URL。
 * 只保留相对文件名、退出状态与安全摘要。
 */
export function sanitizeReportText(
  text: string,
  roots: readonly string[],
): string {
  let output = text
  const sortedRoots = [...new Set(roots.map(item => resolve(item)))].sort(
    (left, right) => right.length - left.length,
  )
  for (const root of sortedRoots) {
    output = output.split(root).join('<redacted-path>')
  }
  return output
    .replace(LOCAL_URL_PATTERN, '<redacted-local-url>')
    .replace(TEMP_PATH_PATTERN, '<redacted-path>')
    .replace(HOME_PATH_PATTERN, '<redacted-path>')
    .replace(WINDOWS_PATH_PATTERN, '<redacted-path>')
}

/** 递归脱敏报告对象里的每个字符串（specOutput、browser.results、errors 等）。 */
export function sanitizeReportValue<T>(value: T, roots: readonly string[]): T {
  if (typeof value === 'string') return sanitizeReportText(value, roots) as T
  if (Array.isArray(value)) {
    return value.map(item => sanitizeReportValue(item, roots)) as T
  }
  if (value !== null && typeof value === 'object') {
    const sanitized: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(
      value as Record<string, unknown>,
    )) {
      sanitized[key] = sanitizeReportValue(entry, roots)
    }
    return sanitized as T
  }
  return value
}
