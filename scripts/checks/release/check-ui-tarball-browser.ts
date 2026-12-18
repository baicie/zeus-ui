/**
 * UI tarball 隔离消费项目浏览器验证（设计 §05-B）。
 *
 * 流程：
 * 1. 在仓库外的临时目录创建工作区与消费项目（绝不写回仓库 node_modules）；
 * 2. 对指定 UI 包（默认 `@zeus-web/dialog`）及其 workspace 依赖执行 pack；
 * 3. 校验实际 tarball 的文件清单、exports 入口、CSS 样式、组件 schema 与摘要；
 * 4. 需要未发布 Core 版本时，从 `--core-tarballs <dir>` 解析候选 tarball；
 *    缺少所需 Core tarball、构建产物或浏览器时 fail-closed 并打印缺少项；
 * 5. 用 `npm install --offline` 把 tarball 真正安装进隔离消费项目（非 link），
 *    逐文件比对安装结果与 tarball 内容；
 * 6. 用 Vite 构建最小消费页，启动本地静态服务，并由
 *    `e2e/consumer-tarball/consumer-tarball.spec.ts` 在真实浏览器中断言
 *    真实 tarball 入口与样式加载，以及 dialog 打开 / Escape / 键盘 / 关闭按钮路径。
 *
 * 用法：
 *   node --import tsx scripts/checks/release/check-ui-tarball-browser.ts \
 *     [--package @zeus-web/dialog] \
 *     [--core-tarballs <Core 候选 tarball 目录>] \
 *     [--browsers chromium,firefox,webkit] \
 *     [--expect-sha256 <目标 tarball 的 64 位 sha256>] \
 *     [--report temp/ui-tarball-browser-report.json] \
 *     [--keep]
 *
 * 先决条件：目标包及其 workspace 依赖的 `dist/` 已构建（如
 * `pnpm --filter @zeus-web/dialog build`）；Core 未发布版本需先打包到候选目录。
 */
import type {
  CandidateTarball,
  IsolatedWorkspace,
  PackageManifest,
  TarballDigest,
} from './ui-tarball-consumer'

import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import {
  basename,
  dirname,
  extname,
  join,
  relative,
  resolve,
  sep,
} from 'node:path'
import process from 'node:process'

import { engineAvailable, selectBrowsers } from '../ai/support/browsers'
import {
  computeTarballDigest,
  createIsolatedWorkspace,
  extractTarballSafely,
  formatMissingRequirements,
  inspectExports,
  isPathInside,
  removeIsolatedWorkspace,
  resolveDependencyClosure,
  resolveReportPath,
  sanitizeReportValue,
  validateCandidateTarballEntries,
  validatePackedManifest,
  validateTarballDigest,
  validateTarballEntries,
  validateTarEntryPath,
} from './ui-tarball-consumer'

const root = resolve(import.meta.dirname, '../../..')
const DEFAULT_PACKAGE = '@zeus-web/dialog'
/** 浏览器 fixture 固定覆盖 dialog 开合与 themes 样式加载。 */
const HARNESS_ROOTS = ['@zeus-web/dialog', '@zeus-web/themes'] as const

interface CheckOptions {
  packageName: string
  coreTarballs?: string
  browsers?: string
  report: string
  expectSha256?: string
  keep: boolean
}

interface WorkspacePackage {
  name: string
  dir: string
  manifest: PackageManifest
}

interface InspectedTarball {
  role: 'workspace' | 'core-candidate'
  file: string
  manifest: PackageManifest
  entries: string[]
  digest: TarballDigest
  extractedDir: string
  jsFiles: string[]
  typeFiles: string[]
  cssFiles: string[]
  schemaFiles: string[]
  errors: string[]
}

interface TarballReport {
  name: string
  version: string
  role: 'workspace' | 'core-candidate'
  file: string
  digest: TarballDigest
  entries: number
  files: { js: number; types: number; css: number; schema: number }
  errors: string[]
}

interface CheckReport {
  check: 'ui-tarball-browser'
  createdAt: string
  target: string
  roots: string[]
  status: 'blocked' | 'failed' | 'passed'
  missing: string[]
  errors: string[]
  tarballs: TarballReport[]
  install?: { packages: number; verified: string[] }
  browser?: {
    engines: string[]
    specExit: number | null
    results?: unknown
  }
  specOutput?: string
}

function optionValue(argv: string[], index: number, name: string): string {
  const value = argv[index + 1]
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`missing value for ${name}`)
  }
  return value
}

function usage(): string {
  return `用法: node --import tsx scripts/checks/release/check-ui-tarball-browser.ts [options]

  --package <@zeus-web/...>   要 pack 并验证的 UI 包（默认 ${DEFAULT_PACKAGE}）
  --core-tarballs <dir>       未发布 Core 包的候选 tarball 目录；缺失即阻断
  --browsers <list>           要求的浏览器引擎（默认 chromium,firefox,webkit）
  --expect-sha256 <hex>       目标包 tarball 的预期 sha256 摘要
  --report <path>             报告路径，必须位于 temp/ 下（默认 temp/ui-tarball-browser-report.json）
  --keep                      保留临时消费项目用于排查
  --help                      打印本说明
`
}

function parseOptions(argv: string[]): CheckOptions {
  const options: CheckOptions = {
    packageName: DEFAULT_PACKAGE,
    report: 'temp/ui-tarball-browser-report.json',
    keep: false,
  }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    switch (arg) {
      case '--package':
        options.packageName = optionValue(argv, index++, arg)
        break
      case '--core-tarballs':
        options.coreTarballs = optionValue(argv, index++, arg)
        break
      case '--browsers':
        options.browsers = optionValue(argv, index++, arg)
        break
      case '--report':
        options.report = optionValue(argv, index++, arg)
        break
      case '--expect-sha256':
        options.expectSha256 = optionValue(argv, index++, arg)
        break
      case '--keep':
        options.keep = true
        break
      case '--help':
      case '-h':
        console.log(usage())
        process.exit(0)
        break
      default:
        throw new Error(`unknown option: ${arg}\n\n${usage()}`)
    }
  }
  return options
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function runCommand(
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): string {
  try {
    return execFileSync(command, args, {
      cwd: options.cwd,
      env: options.env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
    })
  } catch (error) {
    const failure = error as {
      stdout?: string
      stderr?: string
      message?: string
    }
    throw new Error(
      `${command} ${args.join(' ')} failed: ${failure.stderr || failure.stdout || failure.message}`,
    )
  }
}

/** 扫描仓库内所有 `@zeus-web/*` workspace 包（不依赖 pnpm 命令）。 */
function loadWorkspace(repoRoot: string): Map<string, WorkspacePackage> {
  const packages = new Map<string, WorkspacePackage>()
  const add = (dir: string): void => {
    const manifestFile = join(dir, 'package.json')
    if (!existsSync(manifestFile)) return
    const manifest = JSON.parse(
      readFileSync(manifestFile, 'utf8'),
    ) as PackageManifest
    if (!manifest.name?.startsWith('@zeus-web/')) return
    packages.set(manifest.name, { name: manifest.name, dir, manifest })
  }
  const packagesDir = join(repoRoot, 'packages')
  for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'node_modules') continue
    const dir = join(packagesDir, entry.name)
    if (entry.name === 'primitives' || entry.name === 'advanced') {
      for (const child of readdirSync(dir, { withFileTypes: true })) {
        if (child.isDirectory()) add(join(dir, child.name))
      }
    } else {
      add(dir)
    }
  }
  return packages
}

function listTarballEntries(tarball: string): string[] {
  return runCommand('tar', ['-tzf', tarball])
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
}

function readTarballManifest(tarball: string): PackageManifest {
  const stdout = runCommand('tar', ['-xOzf', tarball, 'package/package.json'])
  return JSON.parse(stdout) as PackageManifest
}

/** 从显式目录读取候选 Core tarball；路径不安全的 tarball 直接拒绝。 */
function loadCandidates(directory: string | undefined): CandidateTarball[] {
  if (!directory) return []
  const resolved = resolve(directory)
  if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
    throw new Error(`--core-tarballs is not a directory: ${resolved}`)
  }
  const candidates: CandidateTarball[] = []
  for (const name of readdirSync(resolved)
    .filter(entry => entry.endsWith('.tgz'))
    .sort()) {
    const file = join(resolved, name)
    const entries = listTarballEntries(file)
    const pathErrors = entries.flatMap(entry => validateTarEntryPath(entry))
    if (pathErrors.length > 0) {
      throw new Error(
        `candidate tarball ${name} has unsafe paths: ${pathErrors.join('; ')}`,
      )
    }
    const manifest = readTarballManifest(file)
    if (!manifest.name || !manifest.version) {
      throw new Error(`candidate tarball ${name} has no name/version`)
    }
    candidates.push({ file, manifest })
  }
  return candidates
}

function packWorkspacePackage(
  pkg: WorkspacePackage,
  tarballDir: string,
): string {
  const before = new Set(readdirSync(tarballDir))
  runCommand('pnpm', ['pack', '--pack-destination', tarballDir], {
    cwd: pkg.dir,
  })
  const created = readdirSync(tarballDir).filter(
    name => !before.has(name) && name.endsWith('.tgz'),
  )
  if (created.length !== 1) {
    throw new Error(
      `${pkg.name}: expected exactly one packed tarball, got ${created.length}`,
    )
  }
  return join(tarballDir, created[0]!)
}

function inspectTarball(input: {
  role: 'workspace' | 'core-candidate'
  file: string
  verifyRoot: string
  expectedSha256?: string
}): InspectedTarball {
  const bytes = readFileSync(input.file)
  const digest = computeTarballDigest(bytes)
  const entries = listTarballEntries(input.file)
  const pathErrors = entries.flatMap(entry => validateTarEntryPath(entry))
  if (pathErrors.length > 0) {
    throw new Error(
      `${basename(input.file)}: unsafe tar entries: ${pathErrors.join('; ')}`,
    )
  }
  const extractedDir = extractTarballSafely(
    input.file,
    entries,
    input.verifyRoot,
    `${digest.sha256.slice(0, 16)}-${input.role}`,
  )
  const manifestFile = join(extractedDir, 'package.json')
  if (!existsSync(manifestFile)) {
    throw new Error(
      `${basename(input.file)}: tarball has no package/package.json`,
    )
  }
  const manifest = JSON.parse(
    readFileSync(manifestFile, 'utf8'),
  ) as PackageManifest
  const errors: string[] = []
  errors.push(
    ...validateTarballDigest(
      digest,
      input.expectedSha256 ? { sha256: input.expectedSha256 } : {},
    ),
  )
  errors.push(
    ...(input.role === 'workspace'
      ? validateTarballEntries(entries)
      : validateCandidateTarballEntries(entries)),
  )
  errors.push(
    ...validatePackedManifest(manifest, {
      requirePublishPolicy: input.role === 'workspace',
    }),
  )
  const readText = (tarPath: string): string | undefined => {
    const candidate = resolve(extractedDir, tarPath.replace(/^package\//, ''))
    if (!isPathInside(extractedDir, candidate)) return undefined
    return existsSync(candidate) ? readFileSync(candidate, 'utf8') : undefined
  }
  let inspection: ReturnType<typeof inspectExports> | undefined
  if (manifest.exports && Object.keys(manifest.exports).length > 0) {
    inspection = inspectExports(manifest, entries, readText)
    errors.push(...inspection.errors)
  }
  return {
    role: input.role,
    file: input.file,
    manifest,
    entries,
    digest,
    extractedDir,
    jsFiles: inspection?.jsFiles ?? [],
    typeFiles: inspection?.typeFiles ?? [],
    cssFiles: inspection?.cssFiles ?? [],
    schemaFiles: inspection?.schemaFiles ?? [],
    errors,
  }
}

function toTarballReport(inspected: InspectedTarball): TarballReport {
  return {
    name: inspected.manifest.name,
    version: inspected.manifest.version,
    role: inspected.role,
    file: basename(inspected.file),
    digest: inspected.digest,
    entries: inspected.entries.length,
    files: {
      js: inspected.jsFiles.length,
      types: inspected.typeFiles.length,
      css: inspected.cssFiles.length,
      schema: inspected.schemaFiles.length,
    },
    errors: inspected.errors,
  }
}

function hashFileTree(directory: string): Map<string, string> {
  const files = new Map<string, string>()
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const absolute = join(current, entry.name)
      const relativePath = relative(directory, absolute).split(sep).join('/')
      if (entry.isDirectory()) {
        walk(absolute)
      } else if (entry.isFile()) {
        files.set(
          relativePath,
          createHash('sha256').update(readFileSync(absolute)).digest('hex'),
        )
      } else {
        files.set(relativePath, 'symlink')
      }
    }
  }
  walk(directory)
  return files
}

function diffFileTrees(
  expected: Map<string, string>,
  actual: Map<string, string>,
): string[] {
  const errors: string[] = []
  for (const [path, hash] of expected) {
    const found = actual.get(path)
    if (found === undefined) errors.push(`installed copy is missing ${path}`)
    else if (found !== hash) errors.push(`installed copy differs at ${path}`)
  }
  for (const path of actual.keys()) {
    if (!expected.has(path))
      errors.push(`installed copy has extra file ${path}`)
  }
  return errors
}

/**
 * 用 npm 真正安装 tarball（离线、无 lockfile、不记录 file:/workspace:）。
 * 安装后断言：node_modules 下是真实目录（非符号链接），且文件内容与 tarball 解压结果一致。
 */
function installConsumer(
  workspace: IsolatedWorkspace,
  items: InspectedTarball[],
): { packages: number; verified: string[]; errors: string[] } {
  const errors: string[] = []
  const byName = new Map<string, InspectedTarball>()
  for (const item of items) {
    const existing = byName.get(item.manifest.name)
    if (existing && existing.manifest.version !== item.manifest.version) {
      errors.push(
        `conflicting versions for ${item.manifest.name}: ${existing.manifest.version} and ${item.manifest.version}`,
      )
      continue
    }
    byName.set(item.manifest.name, item)
  }
  if (errors.length > 0) return { packages: 0, verified: [], errors }

  const dependencies = Object.fromEntries(
    [...byName.values()]
      .map(item => [item.manifest.name, item.manifest.version] as const)
      .sort(([left], [right]) => left.localeCompare(right)),
  )
  writeFileSync(
    join(workspace.consumer, 'package.json'),
    `${JSON.stringify(
      {
        name: 'zeus-ui-tarball-consumer',
        private: true,
        type: 'module',
        dependencies,
      },
      null,
      2,
    )}\n`,
  )

  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  runCommand(
    npm,
    [
      'install',
      '--offline',
      '--no-audit',
      '--no-fund',
      '--ignore-scripts',
      '--no-package-lock',
      '--no-save',
      // 必需 peer 已由闭包解析并作为 tarball 显式传入；这里禁止 npm 自行联网补 peer。
      '--legacy-peer-deps',
      ...items.map(item => item.file),
    ],
    {
      cwd: workspace.consumer,
      env: {
        ...process.env,
        npm_config_audit: 'false',
        npm_config_fund: 'false',
        npm_config_offline: 'true',
        [['npm_config', 'update_notifier'].join('_')]: 'false',
      },
    },
  )

  const consumerManifestText = readFileSync(
    join(workspace.consumer, 'package.json'),
    'utf8',
  )
  if (
    consumerManifestText.includes('file:') ||
    consumerManifestText.includes('workspace:')
  ) {
    errors.push(
      'consumer package.json must not record file: or workspace: links',
    )
  }

  const verified: string[] = []
  for (const item of byName.values()) {
    const installedDir = join(
      workspace.consumer,
      'node_modules',
      ...item.manifest.name.split('/'),
    )
    if (!existsSync(installedDir)) {
      errors.push(
        `${item.manifest.name}: npm install did not create node_modules entry`,
      )
      continue
    }
    if (lstatSync(installedDir).isSymbolicLink()) {
      errors.push(
        `${item.manifest.name}: installed as a symlink instead of tarball contents`,
      )
      continue
    }
    const installedManifestPath = join(installedDir, 'package.json')
    if (!existsSync(installedManifestPath)) {
      errors.push(
        `${item.manifest.name}: installed package has no package.json`,
      )
      continue
    }
    const installedManifest = JSON.parse(
      readFileSync(installedManifestPath, 'utf8'),
    ) as PackageManifest
    if (installedManifest.version !== item.manifest.version) {
      errors.push(
        `${item.manifest.name}: installed version ${installedManifest.version} ≠ tarball ${item.manifest.version}`,
      )
    }
    if (JSON.stringify(installedManifest).includes('workspace:')) {
      errors.push(
        `${item.manifest.name}: installed manifest leaks workspace: ranges`,
      )
    }
    const expected = hashFileTree(item.extractedDir)
    const actual = hashFileTree(installedDir)
    // npm 可能重写 package.json 的安装元数据；其余文件必须与 tarball 完全一致。
    expected.delete('package.json')
    actual.delete('package.json')
    errors.push(
      ...diffFileTrees(expected, actual).map(
        message => `${item.manifest.name}: ${message}`,
      ),
    )
    verified.push(`${item.manifest.name}@${item.manifest.version}`)
  }
  return { packages: byName.size, verified, errors }
}

async function buildConsumerApp(workspace: IsolatedWorkspace): Promise<string> {
  const fixtureDir = resolve(root, 'e2e/consumer-tarball/fixture')
  const appDir = join(workspace.root, 'app')
  mkdirSync(appDir, { recursive: true })
  for (const file of readdirSync(fixtureDir)) {
    copyFileSync(join(fixtureDir, file), join(appDir, file))
  }
  const outDir = join(workspace.root, 'app-dist')
  const { build } = await import('vite')
  await build({
    root: appDir,
    configFile: false,
    logLevel: 'warn',
    build: {
      outDir,
      emptyOutDir: true,
      target: 'es2022',
      modulePreload: false,
    },
  })
  return outDir
}

interface StaticServer {
  url: string
  close: () => Promise<void>
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
}

function startStaticServer(directory: string): Promise<StaticServer> {
  return new Promise((resolvePromise, reject) => {
    const server = createServer((request, response) => {
      try {
        const url = new URL(request.url ?? '/', 'http://127.0.0.1')
        if (url.pathname === '/favicon.ico') {
          response.writeHead(204)
          response.end()
          return
        }
        const relativePath = decodeURIComponent(
          url.pathname === '/' ? '/index.html' : url.pathname,
        ).replace(/^\/+/, '')
        const target = resolve(directory, relativePath)
        if (!isPathInside(directory, target)) {
          response.writeHead(403)
          response.end('forbidden')
          return
        }
        if (!existsSync(target) || !statSync(target).isFile()) {
          response.writeHead(404)
          response.end('not found')
          return
        }
        response.writeHead(200, {
          'content-type':
            MIME_TYPES[extname(target)] ?? 'application/octet-stream',
          'cache-control': 'no-store',
        })
        createReadStream(target).pipe(response)
      } catch {
        response.writeHead(500)
        response.end('error')
      }
    })
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      resolvePromise({
        url: `http://127.0.0.1:${port}/`,
        close: () =>
          new Promise<void>(done => {
            server.close(() => done())
          }),
      })
    })
  })
}

/** 必须异步等待子进程：静态服务与 vitest 同进程事件循环，sync spawn 会饿死服务。 */
function runBrowserSpec(
  env: Record<string, string>,
): Promise<{ status: number | null; output: string }> {
  const vitestBin = resolve(root, 'node_modules/vitest/vitest.mjs')
  const config = resolve(root, 'e2e/consumer-tarball/vitest.config.ts')
  return new Promise(resolvePromise => {
    const child = spawn(
      process.execPath,
      [vitestBin, 'run', '--config', config],
      {
        cwd: root,
        env: { ...process.env, ...env },
      },
    )
    let output = ''
    child.stdout?.on('data', chunk => {
      output += String(chunk)
    })
    child.stderr?.on('data', chunk => {
      output += String(chunk)
    })
    child.on('error', error => {
      resolvePromise({ status: 1, output: `${output}\n${errorMessage(error)}` })
    })
    child.on('close', code => {
      resolvePromise({ status: code, output })
    })
  })
}

function writeReport(
  reportPath: string,
  report: CheckReport,
  redactionRoots: readonly string[],
): void {
  mkdirSync(dirname(reportPath), { recursive: true })
  const sanitized = sanitizeReportValue(report, redactionRoots)
  writeFileSync(reportPath, `${JSON.stringify(sanitized, null, 2)}\n`)
}

async function main(): Promise<number> {
  const options = parseOptions(process.argv.slice(2))
  const reportPath = resolveReportPath(root, options.report)
  const report: CheckReport = {
    check: 'ui-tarball-browser',
    createdAt: new Date().toISOString(),
    target: options.packageName,
    roots: [],
    status: 'blocked',
    missing: [],
    errors: [],
    tarballs: [],
  }

  const workspaceMap = loadWorkspace(root)
  if (!workspaceMap.has(options.packageName)) {
    report.errors.push(
      `unknown @zeus-web workspace package: ${options.packageName}`,
    )
    report.status = 'failed'
    writeReport(reportPath, report, [root])
    console.error(`✗ ${report.errors[0]}`)
    return 1
  }

  const roots = [...new Set([options.packageName, ...HARNESS_ROOTS])]
  report.roots = roots
  const workspaceManifests = new Map(
    [...workspaceMap].map(([name, pkg]) => [name, pkg.manifest] as const),
  )

  let candidates: CandidateTarball[]
  try {
    candidates = loadCandidates(options.coreTarballs)
  } catch (error) {
    report.errors.push(errorMessage(error))
    report.status = 'failed'
    writeReport(reportPath, report, [root])
    console.error(`✗ ${errorMessage(error)}`)
    return 1
  }

  const closure = resolveDependencyClosure({
    roots,
    workspace: workspaceManifests,
    candidates,
  })
  const selected = selectBrowsers(options.browsers, {
    available: engineAvailable,
  })
  const missingBuilds = closure.workspaceNeeded.filter(
    name => !existsSync(join(workspaceMap.get(name)!.dir, 'dist')),
  )
  const missing = [
    ...formatMissingRequirements(closure.missing),
    ...closure.errors,
    ...missingBuilds.map(
      name =>
        `build: ${name} dist/ is missing (run \`pnpm --filter ${name} build\`)`,
    ),
    ...selected.missing.map(
      engine =>
        `browser: ${engine} (run \`pnpm exec playwright install ${engine}\`)`,
    ),
  ]
  if (
    options.expectSha256 !== undefined &&
    !/^[0-9a-f]{64}$/i.test(options.expectSha256)
  ) {
    missing.push('digest: --expect-sha256 must be 64 hex characters')
  }
  report.missing = [...new Set(missing)]

  console.log(`• 目标 UI 包: ${options.packageName}`)
  console.log(
    `• 依赖闭包（workspace）: ${closure.workspaceNeeded.join(', ') || '(none)'}`,
  )
  console.log(
    `• Core 候选 tarball: ${closure.candidates.map(item => `${item.manifest.name}@${item.manifest.version}`).join(', ') || '(none)'}`,
  )
  console.log(
    `• 浏览器: ${selected.engines.join(', ')}${selected.missing.length > 0 ? `（缺少 ${selected.missing.join(', ')}）` : ''}`,
  )

  const workspace = createIsolatedWorkspace(root)
  const inspectedItems: InspectedTarball[] = []
  let server: StaticServer | undefined
  try {
    // 缺少构建产物或闭包本身冲突时无法 pack；其余前提缺失仍先 pack/校验 tarball，
    // 以便报告"实际 tarball 的问题"与"缺少的 Core/浏览器"两部分证据。
    if (missingBuilds.length === 0 && closure.errors.length === 0) {
      for (const name of closure.workspaceNeeded) {
        const pkg = workspaceMap.get(name)!
        try {
          const file = packWorkspacePackage(pkg, workspace.tarballs)
          const expectedSha256 =
            options.packageName === name
              ? options.expectSha256?.toLowerCase()
              : undefined
          const inspected = inspectTarball({
            role: 'workspace',
            file,
            verifyRoot: workspace.verify,
            expectedSha256,
          })
          inspectedItems.push(inspected)
          report.errors.push(...inspected.errors)
        } catch (error) {
          report.errors.push(errorMessage(error))
        }
      }
      for (const candidate of closure.candidates) {
        try {
          const inspected = inspectTarball({
            role: 'core-candidate',
            file: candidate.file,
            verifyRoot: workspace.verify,
          })
          inspectedItems.push(inspected)
          report.errors.push(...inspected.errors)
        } catch (error) {
          report.errors.push(errorMessage(error))
        }
      }
      report.tarballs = inspectedItems.map(toTarballReport)
    }

    if (report.errors.length === 0 && report.missing.length === 0) {
      const installed = installConsumer(workspace, inspectedItems)
      report.install = {
        packages: installed.packages,
        verified: installed.verified,
      }
      report.errors.push(...installed.errors)

      if (report.errors.length === 0) {
        const outDir = await buildConsumerApp(workspace)
        server = await startStaticServer(outDir)
        const browserReportPath = join(workspace.root, 'browser-report.json')
        const run = await runBrowserSpec({
          CONSUMER_TARBALL_URL: server.url,
          CONSUMER_TARBALL_BROWSERS: selected.engines.join(','),
          CONSUMER_TARBALL_REPORT: browserReportPath,
        })
        report.browser = {
          engines: [...selected.engines],
          specExit: run.status,
          ...(existsSync(browserReportPath)
            ? { results: JSON.parse(readFileSync(browserReportPath, 'utf8')) }
            : {}),
        }
        report.specOutput = run.output.slice(-4000)
        if (run.status !== 0) {
          report.errors.push(
            `consumer browser spec failed with exit code ${run.status}`,
          )
          console.error(run.output)
        }
      }
    }
  } finally {
    if (server) await server.close()
    if (options.keep) {
      console.log(`• 保留临时消费项目: ${workspace.root}`)
    } else {
      removeIsolatedWorkspace(workspace, { repoRoot: root })
    }
  }

  if (report.errors.length > 0) report.status = 'failed'
  else if (report.missing.length > 0) report.status = 'blocked'
  else report.status = 'passed'

  if (report.missing.length > 0) {
    console.error(
      `\n✗ 缺少前提 ${report.missing.length} 项（fail-closed，不假装通过）:`,
    )
    for (const item of report.missing) console.error(`  - ${item}`)
  }
  if (report.errors.length > 0) {
    console.error(`\n✗ 验证失败 ${report.errors.length} 项:`)
    for (const item of report.errors) console.error(`  - ${item}`)
  }
  if (report.status === 'blocked') {
    console.error('已阻断：隔离安装与浏览器断言均未执行。')
  }
  if (report.status === 'passed') {
    console.log('\n✓ UI tarball 隔离消费浏览器验证通过')
  }

  writeReport(reportPath, report, [root, tmpdir(), workspace.root])
  console.log(`• 报告: ${reportPath}`)
  return report.status === 'passed' ? 0 : 1
}

main()
  .then(code => {
    process.exitCode = code
  })
  .catch(error => {
    console.error(`✗ ${errorMessage(error)}`)
    process.exitCode = 1
  })
