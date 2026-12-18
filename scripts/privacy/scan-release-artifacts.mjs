import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

import {
  emitReport,
  loadTerms,
  PrivacyScanError,
  scanArtifacts,
} from './scan-artifacts.mjs'

const PACKAGE_ROOTS = ['packages', 'packages/primitives', 'packages/advanced']

export function discoverPublishablePackages(root = process.cwd()) {
  const packages = []
  const seen = new Set()
  for (const packageRoot of PACKAGE_ROOTS) {
    const base = resolve(root, packageRoot)
    if (!existsSync(base)) continue
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const dir = resolve(base, entry.name)
      const manifestPath = join(dir, 'package.json')
      if (!existsSync(manifestPath)) continue
      if (seen.has(dir)) continue
      let manifest
      try {
        manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      } catch {
        throw new PrivacyScanError('无法读取工作区包清单，已中止')
      }
      if (typeof manifest.name !== 'string' || !manifest.name) {
        throw new PrivacyScanError('工作区包清单缺少名称，已中止')
      }
      if (manifest.private === true) continue
      seen.add(dir)
      packages.push({ name: manifest.name, dir })
    }
  }
  packages.sort((left, right) => left.name.localeCompare(right.name))
  return packages
}

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function defaultPackPackage(pkg, destination) {
  const result = spawnSync(
    'pnpm',
    ['pack', '--pack-destination', destination],
    {
      cwd: pkg.dir,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    },
  )
  if (result.error || result.status !== 0) {
    throw new PrivacyScanError(`打包 ${pkg.name} 失败，已中止`)
  }
}

export function scanReleaseArtifacts(options = {}) {
  const root = resolve(options.root ?? process.cwd())
  const terms =
    options.terms ?? loadTerms({ cwd: root, termsFile: options.termsFile })
  const packages = discoverPublishablePackages(root)
  if (!packages.length) {
    throw new PrivacyScanError('未发现可发布包，已中止')
  }
  const tempDir = mkdtempSync(join(tmpdir(), 'zeus-release-privacy-'))
  const rel = relative(root, tempDir)
  if (!rel.startsWith('..') && !isAbsolute(rel)) {
    rmSync(tempDir, { recursive: true, force: true })
    throw new PrivacyScanError('临时打包目录位于仓库内，已拒绝')
  }
  try {
    const pack = options.packPackage ?? defaultPackPackage
    for (const pkg of packages) {
      pack(pkg, tempDir)
    }
    const tarballs = readdirSync(tempDir)
      .filter(name => name.endsWith('.tgz'))
      .sort()
    if (tarballs.length !== packages.length) {
      throw new PrivacyScanError(
        `打包产物数量与可发布包数量不一致（期望 ${packages.length}，实际 ${tarballs.length}），已中止`,
      )
    }
    const manifest = {
      files: tarballs.map(name => ({
        path: name,
        sha256: sha256File(join(tempDir, name)),
      })),
    }
    writeFileSync(
      join(tempDir, 'privacy-manifest.json'),
      JSON.stringify(manifest),
    )
    return scanArtifacts({
      cwd: tempDir,
      manifest: 'privacy-manifest.json',
      terms,
      limits: options.limits,
    })
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
}

const USAGE = `用法：node scripts/privacy/scan-release-artifacts.mjs [选项]

将工作区可发布包打包到仓库外的临时目录，按摘要清单校验后扫描每个 .tgz，
结束后清理临时目录。命中时只输出类别与位置，绝不回显命中值。

选项：
  --root <目录>          工作区根目录（默认当前目录）
  --terms-file <文件>    指定私有词表（默认读取 git config privacy.termsFile）
  --json                 输出机器可读报告
  --help                 显示本帮助
`

function parseArgs(argv) {
  const options = { root: process.cwd(), json: false }
  for (let cursor = 0; cursor < argv.length; cursor++) {
    const arg = argv[cursor]
    if (arg === '--help' || arg === '-h') {
      options.help = true
    } else if (arg === '--json') {
      options.json = true
    } else if (arg === '--root' || arg === '--terms-file') {
      const value = argv[cursor + 1]
      if (value === undefined) throw new PrivacyScanError(`${arg} 缺少参数值`)
      if (arg === '--root') options.root = value
      else options.termsFile = value
      cursor += 1
    } else {
      throw new PrivacyScanError(`未知选项 ${arg}`)
    }
  }
  return options
}

function main() {
  let options
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (error) {
    const message =
      error instanceof PrivacyScanError ? error.message : '参数无效'
    process.stderr.write(`[privacy-artifact] ${message}\n`)
    process.exitCode = 2
    return
  }
  if (options.help) {
    process.stdout.write(USAGE)
    return
  }
  let report
  try {
    report = scanReleaseArtifacts(options)
  } catch (error) {
    const partial =
      error instanceof PrivacyScanError && error.partial
        ? error.partial
        : { findings: [], inputs: [], units: 0 }
    report = {
      ok: false,
      findings: partial.findings,
      inputs: partial.inputs,
      units: partial.units,
      error:
        error instanceof PrivacyScanError
          ? error.message
          : '扫描过程发生内部错误，已中止',
    }
  }
  emitReport(report, options.json)
  process.exitCode = report.error ? 2 : report.findings.length > 0 ? 1 : 0
}

const entry = process.argv[1]
if (entry && import.meta.url === pathToFileURL(entry).href) {
  main()
}
