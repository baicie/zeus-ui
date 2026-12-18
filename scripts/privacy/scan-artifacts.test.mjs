/* eslint-disable test/no-import-node-test, unicorn/number-literal-case */
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { crc32, deflateSync, gzipSync } from 'node:zlib'

import {
  discoverPublishablePackages,
  scanReleaseArtifacts,
} from './scan-release-artifacts.mjs'
import { normalize } from './zeus-privacy-rules.mjs'

const scanner = fileURLToPath(new URL('./scan-artifacts.mjs', import.meta.url))
const privateTerm = 'fixture' + 'tenant' + 'marker'
const fakePhone = '1' + '38 0000 0000'
const fakeToken = `ghp_${'x'.repeat(24)}`
const fakePassword = `password: "${'a'.repeat(16)}"`
const markers = [privateTerm, fakePhone, fakeToken, fakePassword]

function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), 'artifact-privacy-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const write = (name, data) => {
    const target = join(dir, name)
    mkdirSync(join(target, '..'), { recursive: true })
    writeFileSync(target, data)
    return target
  }
  const termsFile = write('terms.txt', `${privateTerm}\n`)
  return { dir, write, termsFile }
}

function assertNoLeak(result) {
  const output = `${result.stdout}\n${result.stderr}`
  for (const marker of markers) {
    assert.ok(!output.includes(marker), '输出不得包含命中值')
  }
}

function run(args, cwd) {
  const result = spawnSync(process.execPath, [scanner, ...args], {
    cwd,
    encoding: 'utf8',
  })
  assertNoLeak(result)
  return result
}

function buildTar(entries) {
  const chunks = []
  for (const entry of entries) {
    const data = Buffer.isBuffer(entry.data)
      ? entry.data
      : Buffer.from(entry.data ?? '', 'utf8')
    const header = Buffer.alloc(512)
    header.write(entry.name, 0, 100, 'utf8')
    header.write('0000644\0', 100, 8, 'ascii')
    header.write('0000000\0', 108, 8, 'ascii')
    header.write('0000000\0', 116, 8, 'ascii')
    header.write(
      `${data.length.toString(8).padStart(11, '0')}\0`,
      124,
      12,
      'ascii',
    )
    header.write('00000000000\0', 136, 12, 'ascii')
    header.write('        ', 148, 8, 'ascii')
    header.write(entry.type ?? '0', 156, 1, 'ascii')
    if (entry.linkname) header.write(entry.linkname, 157, 100, 'utf8')
    header.write('ustar\0', 257, 6, 'ascii')
    header.write('00', 263, 2, 'ascii')
    let checksum = 0
    for (const byte of header) checksum += byte
    header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')
    chunks.push(header, data)
    const padding = (512 - (data.length % 512)) % 512
    if (padding) chunks.push(Buffer.alloc(padding))
  }
  chunks.push(Buffer.alloc(1024))
  return Buffer.concat(chunks)
}

function buildTgz(entries) {
  return gzipSync(buildTar(entries))
}

function buildPng(chunks) {
  const parts = [Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])]
  for (const chunk of chunks) {
    const data = Buffer.isBuffer(chunk.data)
      ? chunk.data
      : Buffer.from(chunk.data, 'utf8')
    const type = Buffer.from(chunk.type, 'ascii')
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length, 0)
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(Buffer.concat([type, data])) >>> 0, 0)
    parts.push(length, type, data, crc)
  }
  return Buffer.concat(parts)
}

function buildJpeg(segments) {
  const parts = [Buffer.from([0xff, 0xd8])]
  for (const segment of segments) {
    const data = Buffer.isBuffer(segment.data)
      ? segment.data
      : Buffer.from(segment.data, 'utf8')
    const header = Buffer.alloc(4)
    header[0] = 0xff
    header[1] = segment.marker
    header.writeUInt16BE(data.length + 2, 2)
    parts.push(header, data)
  }
  parts.push(Buffer.from([0xff, 0xd9]))
  return Buffer.concat(parts)
}

function tiffAsciiTag(tag, text) {
  const value = Buffer.from(`${text}\0`, 'utf8')
  const buffer = Buffer.alloc(26 + value.length)
  buffer.write('II', 0, 2, 'latin1')
  buffer.writeUInt16LE(42, 2)
  buffer.writeUInt32LE(8, 4)
  buffer.writeUInt16LE(1, 8)
  buffer.writeUInt16LE(tag, 10)
  buffer.writeUInt16LE(2, 12)
  buffer.writeUInt32LE(value.length, 14)
  buffer.writeUInt32LE(26, 18)
  buffer.writeUInt32LE(0, 22)
  value.copy(buffer, 26)
  return buffer
}

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

test('npm tarball 命中私有词表时阻断且不回显，干净产物通过', t => {
  const { dir, write, termsFile } = workspace(t)
  const clean = write(
    'clean.tgz',
    buildTgz([
      {
        name: 'package/package.json',
        data: '{"name":"fixture-pkg","version":"1.0.0"}\n',
      },
      {
        name: 'package/dist/index.js',
        data: 'export const answer = 42\n',
      },
    ]),
  )
  const cleanResult = run(['--terms-file', termsFile, clean], dir)
  assert.equal(cleanResult.status, 0, cleanResult.stderr)
  assert.match(cleanResult.stdout, /未发现隐私命中/)

  const dirty = write(
    'dirty.tgz',
    buildTgz([
      {
        name: 'package/package.json',
        data: '{"name":"fixture-pkg","version":"1.0.0"}\n',
      },
      {
        name: 'package/dist/index.js',
        data: `export const marker = "${privateTerm}"\n`,
      },
    ]),
  )
  const dirtyResult = run(['--terms-file', termsFile, dirty], dir)
  assert.equal(dirtyResult.status, 1, dirtyResult.stderr)
  assert.match(dirtyResult.stderr, /本机禁止公开的标识/)
  assert.match(dirtyResult.stderr, /package\/dist\/index\.js:1/)
  assert.ok(!dirtyResult.stdout.includes(privateTerm))

  const real = write(
    'real/package.json',
    JSON.stringify({
      name: 'fixture-real-pack',
      version: '1.0.0',
      files: ['dist'],
    }),
  )
  const realPkgDir = join(dir, 'real')
  write('real/README.md', '# fixture\n')
  write('real/dist/index.js', 'export const ok = true\n')
  const pack = spawnSync('npm', ['pack', '--pack-destination', dir], {
    cwd: realPkgDir,
    encoding: 'utf8',
  })
  assert.equal(pack.status, 0, 'npm pack 应成功')
  const realTgz = join(dir, 'fixture-real-pack-1.0.0.tgz')
  const realResult = run(['--terms-file', termsFile, realTgz], dir)
  assert.equal(realResult.status, 0, realResult.stderr)
  assert.ok(real)
})

test('source map、HTML/JS/CSS、JSON 报告与日志尾部均被扫描', t => {
  const { dir, write, termsFile } = workspace(t)
  const escaped = `\\u0066${privateTerm.slice(1)}`
  const map = write(
    'bundle.js.map',
    `{"version":3,"sources":["src/a.ts"],"sourcesContent":["const marker = \\"${escaped}\\""],"mappings":""}`,
  )
  const mapResult = run(['--terms-file', termsFile, map], dir)
  assert.equal(mapResult.status, 1, mapResult.stderr)
  assert.match(mapResult.stderr, /本机禁止公开的标识/)
  assert.match(mapResult.stderr, /sourcesContent\[0\]/)

  const badMap = write('broken.js.map', '{"version":')
  const badMapResult = run(['--terms-file', termsFile, badMap], dir)
  assert.equal(badMapResult.status, 2)
  assert.match(badMapResult.stderr, /不是有效 JSON/)

  const site = join(dir, 'site')
  mkdirSync(site, { recursive: true })
  write('site/index.html', `<p>${fakePhone}</p>\n`)
  write('site/app.js', `const token = "${fakeToken}"\n`)
  write('site/style.css', `.x { ${fakePassword}; }\n`)
  const siteResult = run(['--terms-file', termsFile, site], dir)
  assert.equal(siteResult.status, 1, siteResult.stderr)
  assert.match(siteResult.stderr, /site\/index\.html:1/)
  assert.match(siteResult.stderr, /site\/app\.js:1/)
  assert.match(siteResult.stderr, /site\/style\.css:1/)

  const report = write(
    'report.json',
    `{"summary":{"note":"${escaped}"},"count":3}\n`,
  )
  const reportResult = run(['--terms-file', termsFile, report], dir)
  assert.equal(reportResult.status, 1, reportResult.stderr)
  assert.match(reportResult.stderr, /报告键值|\$\.summary\.note/)

  const log = write('run.log', `${'clean line\n'.repeat(200)}${privateTerm}\n`)
  const tailResult = run(
    ['--terms-file', termsFile, '--tail-bytes', '256', log],
    dir,
  )
  assert.equal(tailResult.status, 1, tailResult.stderr)
  assert.match(tailResult.stderr, /尾部/)
  const limited = run(
    ['--terms-file', termsFile, '--max-input-bytes', '128', log],
    dir,
  )
  assert.equal(limited.status, 2)
  assert.match(limited.stderr, /大小上限/)
  const tailWithLimit = run(
    [
      '--terms-file',
      termsFile,
      '--max-input-bytes',
      '128',
      '--tail-bytes',
      '256',
      log,
    ],
    dir,
  )
  assert.equal(tailWithLimit.status, 1, tailWithLimit.stderr)
})

test('PNG/JPEG 文本元数据命中阻断，不支持或损坏格式明确失败', t => {
  const { dir, write, termsFile } = workspace(t)
  const ihdr = {
    type: 'IHDR',
    data: Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]),
  }
  const pngCases = [
    {
      name: 'text.png',
      chunk: {
        type: 'tEXt',
        data: Buffer.concat([
          Buffer.from('Comment\0', 'latin1'),
          Buffer.from(privateTerm, 'utf8'),
        ]),
      },
    },
    {
      name: 'ztxt.png',
      chunk: {
        type: 'zTXt',
        data: Buffer.concat([
          Buffer.from('Comment\0\0', 'latin1'),
          deflateSync(Buffer.from(privateTerm, 'utf8')),
        ]),
      },
    },
    {
      name: 'itxt.png',
      chunk: {
        type: 'iTXt',
        data: Buffer.concat([
          Buffer.from('Comment\0\x01\x00en\0translated\0', 'latin1'),
          deflateSync(Buffer.from(privateTerm, 'utf8')),
        ]),
      },
    },
  ]
  for (const entry of pngCases) {
    const path = write(
      entry.name,
      buildPng([ihdr, entry.chunk, { type: 'IEND', data: Buffer.alloc(0) }]),
    )
    const result = run(['--terms-file', termsFile, path], dir)
    assert.equal(result.status, 1, `${entry.name}: ${result.stderr}`)
    assert.match(result.stderr, /本机禁止公开的标识/)
  }
  const cleanPng = write(
    'clean.png',
    buildPng([
      ihdr,
      { type: 'tEXt', data: 'Comment\0safe' },
      { type: 'IEND', data: Buffer.alloc(0) },
    ]),
  )
  assert.equal(run(['--terms-file', termsFile, cleanPng], dir).status, 0)

  const exif = Buffer.concat([
    Buffer.from('Exif\0\0', 'latin1'),
    tiffAsciiTag(0x013b, privateTerm),
  ])
  const jpegCases = [
    {
      name: 'com.jpg',
      segments: [{ marker: 0xfe, data: privateTerm }],
    },
    {
      name: 'exif.jpg',
      segments: [{ marker: 0xe1, data: exif }],
    },
    {
      name: 'xmp.jpg',
      segments: [
        {
          marker: 0xe1,
          data: Buffer.concat([
            Buffer.from('http://ns.adobe.com/xap/1.0/\0', 'latin1'),
            Buffer.from(`<x xmp="x">${privateTerm}</x>`, 'utf8'),
          ]),
        },
      ],
    },
  ]
  for (const entry of jpegCases) {
    const path = write(entry.name, buildJpeg(entry.segments))
    const result = run(['--terms-file', termsFile, path], dir)
    assert.equal(result.status, 1, `${entry.name}: ${result.stderr}`)
    assert.match(result.stderr, /本机禁止公开的标识/)
  }
  const cleanJpeg = write(
    'clean.jpg',
    buildJpeg([{ marker: 0xfe, data: 'safe metadata' }]),
  )
  assert.equal(run(['--terms-file', termsFile, cleanJpeg], dir).status, 0)

  const truncated = write(
    'truncated.png',
    buildPng([ihdr, { type: 'IEND', data: Buffer.alloc(0) }]).subarray(0, 30),
  )
  assert.equal(run(['--terms-file', termsFile, truncated], dir).status, 2)
  const fakePng = write('fake.png', 'not an image')
  assert.equal(run(['--terms-file', termsFile, fakePng], dir).status, 2)
  const unsupported = write('data.bin', Buffer.from([0, 1, 2, 3, 0]))
  const unsupportedResult = run(['--terms-file', termsFile, unsupported], dir)
  assert.equal(unsupportedResult.status, 2)
  assert.match(unsupportedResult.stderr, /不支持的格式/)
})

test('摘要校验、冲突、清单与归档路径逃逸全部 fail-closed', t => {
  const { dir, write, termsFile } = workspace(t)
  const goodTgz = write(
    'good.tgz',
    buildTgz([{ name: 'package/package.json', data: '{"name":"fixture"}\n' }]),
  )
  const digest = sha256File(goodTgz)
  write(
    'manifest.json',
    JSON.stringify({ files: [{ path: 'good.tgz', sha256: digest }] }),
  )
  const ok = run(
    ['--terms-file', termsFile, '--manifest', 'manifest.json'],
    dir,
  )
  assert.equal(ok.status, 0, ok.stderr)

  write(
    'wrong.json',
    JSON.stringify({
      files: [{ path: 'good.tgz', sha256: '0'.repeat(64) }],
    }),
  )
  const mismatch = run(
    ['--terms-file', termsFile, '--manifest', 'wrong.json'],
    dir,
  )
  assert.equal(mismatch.status, 2)
  assert.match(mismatch.stderr, /期望摘要不符/)

  const conflict = run(
    [
      '--terms-file',
      termsFile,
      '--manifest',
      'manifest.json',
      '--expect',
      `good.tgz=${'0'.repeat(64)}`,
    ],
    dir,
  )
  assert.equal(conflict.status, 2)
  assert.match(conflict.stderr, /摘要期望冲突/)

  write(
    'escape.json',
    JSON.stringify({
      files: [{ path: '../outside.tgz', sha256: digest }],
    }),
  )
  const manifestEscape = run(
    ['--terms-file', termsFile, '--manifest', 'escape.json'],
    dir,
  )
  assert.equal(manifestEscape.status, 2)
  assert.match(manifestEscape.stderr, /逃逸/)

  const archiveEscape = write(
    'escape.tgz',
    buildTgz([{ name: '../escape.js', data: 'safe' }]),
  )
  const escapeResult = run(['--terms-file', termsFile, archiveEscape], dir)
  assert.equal(escapeResult.status, 2)
  assert.match(escapeResult.stderr, /逃逸/)

  const directoryEscape = write(
    'dir-escape.tgz',
    buildTgz([{ name: '../escape-dir/', type: '5', data: '' }]),
  )
  const directoryEscapeResult = run(
    ['--terms-file', termsFile, directoryEscape],
    dir,
  )
  assert.equal(directoryEscapeResult.status, 2)
  assert.match(directoryEscapeResult.stderr, /逃逸/)

  const absoluteEntry = write(
    'absolute.tgz',
    buildTgz([{ name: '/tmp/absolute.js', data: 'safe' }]),
  )
  const absoluteResult = run(['--terms-file', termsFile, absoluteEntry], dir)
  assert.equal(absoluteResult.status, 2)
  assert.match(absoluteResult.stderr, /绝对路径/)

  const linkArchive = write(
    'link.tgz',
    buildTgz([
      {
        name: 'package/link',
        type: '2',
        linkname: '/etc/passwd',
        data: '',
      },
    ]),
  )
  const linkResult = run(['--terms-file', termsFile, linkArchive], dir)
  assert.equal(linkResult.status, 2)
  assert.match(linkResult.stderr, /链接条目/)

  const tooBig = write(
    'big.tgz',
    buildTgz([{ name: 'package/big.txt', data: 'a'.repeat(2048) }]),
  )
  const bigResult = run(
    ['--terms-file', termsFile, '--max-entry-bytes', '512', tooBig],
    dir,
  )
  assert.equal(bigResult.status, 2)
  assert.match(bigResult.stderr, /大小上限/)

  const missing = run(['--terms-file', termsFile, 'does-not-exist.tgz'], dir)
  assert.equal(missing.status, 2)
})

test('release 打包扫描会使用期望摘要并在结束清理临时目录', t => {
  const { dir, write } = workspace(t)
  write(
    'packages/demo/package.json',
    JSON.stringify({ name: '@fixture/demo', version: '1.0.0' }),
  )
  write(
    'packages/private/package.json',
    JSON.stringify({
      name: '@fixture/private',
      version: '1.0.0',
      private: true,
    }),
  )
  assert.deepEqual(
    discoverPublishablePackages(dir).map(pkg => pkg.name),
    ['@fixture/demo'],
  )
  let captured
  const makePack = marker => (pkg, destination) => {
    captured = destination
    writeFileSync(
      join(destination, 'fixture-demo-1.0.0.tgz'),
      buildTgz([
        { name: 'package/package.json', data: '{"name":"@fixture/demo"}\n' },
        { name: 'package/dist/index.js', data: marker },
      ]),
    )
    assert.equal(pkg.name, '@fixture/demo')
  }
  const clean = scanReleaseArtifacts({
    root: dir,
    terms: [normalize(privateTerm)],
    packPackage: makePack('export const clean = true\n'),
  })
  assert.equal(clean.ok, true, JSON.stringify(clean.findings))
  assert.ok(captured && !captured.includes(dir))

  let badCaptured
  const dirty = scanReleaseArtifacts({
    root: dir,
    terms: [normalize(privateTerm)],
    packPackage: (pkg, destination) => {
      badCaptured = destination
      makePack(`export const marker = "${privateTerm}"\n`)(pkg, destination)
    },
  })
  assert.equal(dirty.ok, false)
  assert.ok(dirty.findings.length > 0)
  assert.equal(dirty.findings[0].category, '本机禁止公开的标识')
  assert.ok(badCaptured)
  assert.equal(existsSync(badCaptured), false)
})

test('仅 LICENSE/COPYING 白名单版权行放行，其它邮箱与其它文件仍阻断', t => {
  const { dir, write, termsFile } = workspace(t)
  const repoLicense = fileURLToPath(
    new URL('../../packages/genui/schema/LICENSE', import.meta.url),
  )
  const repoLines = readFileSync(repoLicense, 'utf8').split(/\r?\n/)
  const credits = [repoLines[206], repoLines[207]]
  assert.ok(credits.every(line => typeof line === 'string' && line.length > 0))

  const actual = run(['--terms-file', termsFile, repoLicense], dir)
  assert.equal(actual.status, 0, actual.stderr)

  for (const name of ['LICENSE', 'pkg/COPYING']) {
    const file = write(name, `${credits.join('\n')}\n`)
    const result = run(['--terms-file', termsFile, file], dir)
    assert.equal(result.status, 0, `${name}: ${result.stderr}`)
  }

  const fictionalEmail = `${['fixture', 'person'].join('.')}@${[
    'fictional',
    'mail',
    'example',
    'org',
  ].join('.')}`
  const licenseExtra = write(
    'with-extra/LICENSE',
    `${credits.join('\n')}\ncontact ${fictionalEmail}\n`,
  )
  const extraResult = run(['--terms-file', termsFile, licenseExtra], dir)
  assert.equal(extraResult.status, 1, extraResult.stderr)
  assert.match(extraResult.stderr, /非匿名邮箱/)
  assert.ok(
    !`${extraResult.stdout}${extraResult.stderr}`.includes(fictionalEmail),
  )

  const ordinary = write('ordinary/notes.txt', `${credits[0]}\n`)
  const ordinaryResult = run(['--terms-file', termsFile, ordinary], dir)
  assert.equal(ordinaryResult.status, 1, ordinaryResult.stderr)
  assert.match(ordinaryResult.stderr, /非匿名邮箱/)
  assert.ok(
    !`${ordinaryResult.stdout}${ordinaryResult.stderr}`.includes(credits[0]),
  )

  const appended = write(
    'with-appended/LICENSE',
    `${credits[0]} ${fictionalEmail}\n`,
  )
  const appendedResult = run(['--terms-file', termsFile, appended], dir)
  assert.equal(appendedResult.status, 1, appendedResult.stderr)
  assert.match(appendedResult.stderr, /非匿名邮箱/)
  assert.ok(
    !`${appendedResult.stdout}${appendedResult.stderr}`.includes(
      fictionalEmail,
    ),
  )
})
