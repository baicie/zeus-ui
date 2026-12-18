/* eslint-disable unicorn/number-literal-case */
import { Buffer } from 'node:buffer'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  closeSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
} from 'node:fs'
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  posix,
  relative,
  resolve,
} from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { crc32, gunzipSync, inflateSync } from 'node:zlib'

import {
  findContentIssue,
  isAllowedLicenseCreditLine,
  LICENSE_CREDIT_FILE_NAMES,
  normalize,
} from './zeus-privacy-rules.mjs'

export class PrivacyScanError extends Error {}

function fail(reason) {
  throw new PrivacyScanError(reason)
}

export const DEFAULT_LIMITS = Object.freeze({
  maxInputBytes: 64 * 1024 * 1024,
  maxEntryBytes: 32 * 1024 * 1024,
  maxTotalBytes: 128 * 1024 * 1024,
  maxArchiveBytes: 128 * 1024 * 1024,
  maxMetadataBytes: 4 * 1024 * 1024,
  maxEntries: 20_000,
  maxFiles: 10_000,
  maxDepth: 2,
  maxFindings: 100,
})

const TEXT_EXTENSIONS = new Set([
  '.html',
  '.htm',
  '.xhtml',
  '.js',
  '.mjs',
  '.cjs',
  '.jsx',
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.css',
  '.scss',
  '.less',
  '.txt',
  '.text',
  '.log',
  '.md',
  '.markdown',
  '.csv',
  '.tsv',
  '.xml',
  '.svg',
  '.vue',
  '.svelte',
  '.yml',
  '.yaml',
  '.toml',
  '.ini',
  '.cfg',
  '.conf',
  '.env',
  '.properties',
  '.sql',
  '.graphql',
  '.gql',
  '.rst',
  '.adoc',
  '.sh',
  '.bash',
  '.zsh',
])

const NO_EXTENSION_TEXT = new Set([
  'license',
  'licence',
  'readme',
  'changelog',
  'notice',
  'authors',
  'copying',
])

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const XMP_HEADER = 'http://ns.adobe.com/xap/1.0/\0'
const XMP_EXTENSION_HEADER = 'http://ns.adobe.com/xmp/extension/\0'
const EXIF_HEADER = 'Exif\0\0'

function validateLimits(limits) {
  for (const [key, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      fail(`扫描限制 ${key} 必须是正整数`)
    }
  }
}

export function loadTerms({ cwd = process.cwd(), termsFile } = {}) {
  let file = termsFile
  if (!file) {
    const result = spawnSync(
      'git',
      ['config', '--local', '--default', '', '--get', 'privacy.termsFile'],
      { cwd, encoding: 'utf8' },
    )
    if (result.error) fail('无法读取本机隐私配置，已中止')
    if (result.status === 0) {
      file = result.stdout.trim()
    } else if (
      result.status === 1 ||
      /not a git repository/i.test(result.stderr ?? '')
    ) {
      file = ''
    } else {
      fail('无法读取本机隐私配置，已中止')
    }
  }
  if (!file) return []
  let content
  try {
    content = readFileSync(resolve(cwd, file), 'utf8')
  } catch {
    fail('无法读取本机敏感词表，已中止')
  }
  const terms = content.split(/\r?\n/).map(normalize).filter(Boolean)
  if (!terms.length) fail('本机敏感词表为空，已中止')
  return terms
}

function createState(terms, limits) {
  return {
    terms,
    limits,
    findings: [],
    inputs: [],
    units: 0,
    totalBytes: 0,
    tailBytes: 0,
  }
}

function addFinding(state, category, location) {
  if (state.findings.length >= state.limits.maxFindings) {
    fail('命中数量超过报告上限，已中止')
  }
  state.findings.push({ category, location })
}

function decodeUtf8(bytes, label) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    fail(`${label} 不是有效的 UTF-8 文本`)
  }
}

function decodeLossy(bytes) {
  return new TextDecoder('utf-8').decode(bytes)
}

function scanText(state, text, locationBase, { licenseCredits = false } = {}) {
  const lines = text.split(/\r?\n/)
  for (let index = 0; index < lines.length; index++) {
    if (licenseCredits && isAllowedLicenseCreditLine(lines[index])) continue
    const issue = findContentIssue(lines[index], state.terms)
    if (issue) {
      addFinding(state, issue.category, `${locationBase}:${index + 1}`)
      return true
    }
  }
  return false
}

function walkJson(state, value, pointer, label) {
  if (typeof value === 'string') {
    scanText(state, value, `${label} ${pointer}`)
    return
  }
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) {
      walkJson(state, value[index], `${pointer}[${index}]`, label)
    }
    return
  }
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) {
      const keyIssue = findContentIssue(key, state.terms)
      if (keyIssue) {
        addFinding(state, keyIssue.category, `${label} ${pointer} 键名`)
        walkJson(state, value[key], `${pointer}.<键名>`, label)
      } else {
        walkJson(state, value[key], `${pointer}.${key}`, label)
      }
    }
  }
}

function scanJson(state, bytes, label, { sourceMap = false } = {}) {
  const text = decodeUtf8(bytes, label)
  let value
  try {
    value = JSON.parse(text)
  } catch {
    fail(`${label} 不是有效 JSON`)
  }
  if (sourceMap) {
    if (
      !value ||
      typeof value !== 'object' ||
      value.version !== 3 ||
      (value.sources !== undefined && !Array.isArray(value.sources)) ||
      (value.sourcesContent !== undefined &&
        !Array.isArray(value.sourcesContent))
    ) {
      fail(`${label} 不是有效的 source map`)
    }
  }
  const before = state.findings.length
  walkJson(state, value, '$', label)
  if (state.findings.length === before) {
    scanText(state, text, `${label} 原文`)
  }
}

function scanJsonLines(state, bytes, label) {
  const text = decodeUtf8(bytes, label)
  const lines = text.split(/\r?\n/)
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim()
    if (!line) continue
    let value
    try {
      value = JSON.parse(line)
    } catch {
      fail(`${label} 第 ${index + 1} 行不是有效 JSON`)
    }
    walkJson(state, value, `$[行${index + 1}]`, label)
  }
}

function inflateMetadata(data, label, limits) {
  if (data.length > limits.maxMetadataBytes) {
    fail(`${label} 元数据超过大小上限`)
  }
  try {
    return inflateSync(data, { maxOutputLength: limits.maxMetadataBytes })
  } catch {
    fail(`${label} 元数据解压失败或超过大小上限`)
  }
}

function readTiffU16(buffer, offset, little) {
  return little ? buffer.readUInt16LE(offset) : buffer.readUInt16BE(offset)
}

function readTiffU32(buffer, offset, little) {
  return little ? buffer.readUInt32LE(offset) : buffer.readUInt32BE(offset)
}

const XP_TEXT_TAGS = new Set([0x9c9b, 0x9c9c, 0x9c9d, 0x9c9e, 0x9c9f])

function scanUserComment(state, raw, little, location) {
  if (raw.length < 8) {
    scanText(state, decodeLossy(raw), location)
    return
  }
  const header = raw.subarray(0, 8).toString('latin1')
  const body = raw.subarray(8)
  if (header.startsWith('UNICODE')) {
    const text = new TextDecoder(little ? 'utf-16le' : 'utf-16be').decode(body)
    scanText(state, text.replace(/\0+$/, ''), location)
  } else if (header.startsWith('ASCII') || header.startsWith('JIS')) {
    scanText(state, decodeLossy(body).replace(/\0+$/, ''), location)
  } else {
    scanText(state, decodeLossy(raw).replace(/\0+$/, ''), location)
  }
}

function scanExifTiff(state, buffer, label) {
  if (buffer.length < 8) fail(`${label} 的 EXIF 数据截断`)
  const order = buffer.toString('latin1', 0, 2)
  if (order !== 'II' && order !== 'MM') {
    fail(`${label} 的 EXIF 字节序无效`)
  }
  const little = order === 'II'
  if (readTiffU16(buffer, 2, little) !== 42) {
    fail(`${label} 的 EXIF 头无效`)
  }
  const firstIfd = readTiffU32(buffer, 4, little)
  if (firstIfd === 0) fail(`${label} 的 EXIF 缺少 IFD`)
  const visited = new Set()
  const typeSizes = {
    1: 1,
    2: 1,
    3: 2,
    4: 4,
    5: 8,
    6: 1,
    7: 1,
    8: 2,
    9: 4,
    10: 8,
    11: 4,
    12: 8,
  }

  const walkIfd = ifdOffset => {
    if (visited.has(ifdOffset)) return
    if (visited.size >= 16) fail(`${label} 的 EXIF IFD 数量超过上限`)
    visited.add(ifdOffset)
    if (ifdOffset + 2 > buffer.length) fail(`${label} 的 EXIF 数据截断`)
    const count = readTiffU16(buffer, ifdOffset, little)
    if (count > 512) fail(`${label} 的 EXIF 条目数超过上限`)
    for (let index = 0; index < count; index++) {
      const entry = ifdOffset + 2 + index * 12
      if (entry + 12 > buffer.length) {
        fail(`${label} 的 EXIF 数据截断`)
      }
      const tag = readTiffU16(buffer, entry, little)
      const type = readTiffU16(buffer, entry + 2, little)
      const num = readTiffU32(buffer, entry + 4, little)
      const unit = typeSizes[type]
      if (!unit) continue
      const total = unit * num
      if (!Number.isSafeInteger(total) || total > 16 * 1024 * 1024) {
        fail(`${label} 的 EXIF 字段过大`)
      }
      const valueOffset =
        total > 4 ? readTiffU32(buffer, entry + 8, little) : entry + 8
      if (total > 0 && valueOffset + total > buffer.length) {
        fail(`${label} 的 EXIF 数据截断`)
      }
      if (tag === 0x8769 || tag === 0x8825 || tag === 0xa005) {
        if ((type === 4 || type === 13) && num >= 1 && num <= 64) {
          for (let sub = 0; sub < num; sub++) {
            const pointer =
              num === 1
                ? readTiffU32(buffer, entry + 8, little)
                : readTiffU32(buffer, valueOffset + sub * 4, little)
            walkIfd(pointer)
          }
        }
        continue
      }
      const raw = buffer.subarray(valueOffset, valueOffset + total)
      const location = `${label} 标签0x${tag.toString(16)}`
      if (type === 2) {
        scanText(state, decodeLossy(raw).replace(/\0+$/, ''), location)
      } else if (tag === 0x9286 && type === 7) {
        scanUserComment(state, raw, little, location)
      } else if (XP_TEXT_TAGS.has(tag) && type === 1) {
        const text = new TextDecoder('utf-16le').decode(raw).replace(/\0+$/, '')
        scanText(state, text, location)
      }
    }
    const nextOffset = ifdOffset + 2 + count * 12
    if (nextOffset + 4 > buffer.length) {
      fail(`${label} 的 EXIF 数据截断`)
    }
    const next = readTiffU32(buffer, nextOffset, little)
    if (next !== 0) walkIfd(next)
  }

  walkIfd(firstIfd)
}

function scanPng(state, bytes, label) {
  const limits = state.limits
  if (bytes.length < 8 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    fail(`${label} 不是有效的 PNG`)
  }
  let offset = 8
  let chunkIndex = 0
  let metadataIndex = 0
  let ended = false
  while (offset < bytes.length) {
    if (offset + 12 > bytes.length) fail(`${label} 的 PNG 数据截断`)
    const length = bytes.readUInt32BE(offset)
    const type = bytes.toString('latin1', offset + 4, offset + 8)
    if (!/^[A-Z]{4}$/i.test(type)) fail(`${label} 的 PNG 块类型无效`)
    const dataStart = offset + 8
    const dataEnd = dataStart + length
    const next = dataEnd + 4
    if (dataEnd < dataStart || next > bytes.length) {
      fail(`${label} 的 PNG 数据截断`)
    }
    const storedCrc = bytes.readUInt32BE(dataEnd)
    const actualCrc = crc32(bytes.subarray(offset + 4, dataEnd)) >>> 0
    if (storedCrc !== actualCrc) fail(`${label} 的 PNG 块校验失败`)
    chunkIndex += 1
    if (chunkIndex > limits.maxEntries) {
      fail(`${label} 的 PNG 块数量超过上限`)
    }
    if (type === 'IEND') {
      if (length !== 0) fail(`${label} 的 PNG IEND 块无效`)
      ended = true
      offset = next
      break
    }
    const data = bytes.subarray(dataStart, dataEnd)
    const isTextChunk = type === 'tEXt' || type === 'zTXt' || type === 'iTXt'
    if (isTextChunk || type === 'eXIf') {
      metadataIndex += 1
      if (length > limits.maxMetadataBytes) {
        fail(`${label} 的 PNG 元数据块超过大小上限`)
      }
      const location = `${label}#${type}[${metadataIndex}]`
      if (type === 'tEXt') {
        const separator = data.indexOf(0)
        if (separator < 1 || separator > 79) {
          fail(`${label} 的 PNG tEXt 关键字无效`)
        }
        scanText(state, decodeLossy(data.subarray(0, separator)), location)
        scanText(state, decodeLossy(data.subarray(separator + 1)), location)
      } else if (type === 'zTXt') {
        const separator = data.indexOf(0)
        if (separator < 1 || separator > 79 || separator + 2 > data.length) {
          fail(`${label} 的 PNG zTXt 关键字无效`)
        }
        if (data[separator + 1] !== 0) {
          fail(`${label} 的 PNG zTXt 压缩方式不支持`)
        }
        scanText(state, decodeLossy(data.subarray(0, separator)), location)
        const inflated = inflateMetadata(
          data.subarray(separator + 2),
          label,
          limits,
        )
        scanText(state, decodeLossy(inflated), location)
      } else if (type === 'iTXt') {
        const separator = data.indexOf(0)
        if (separator < 1 || separator > 79 || separator + 3 > data.length) {
          fail(`${label} 的 PNG iTXt 关键字无效`)
        }
        const flag = data[separator + 1]
        const method = data[separator + 2]
        if ((flag !== 0 && flag !== 1) || method !== 0) {
          fail(`${label} 的 PNG iTXt 压缩参数不支持`)
        }
        const languageStart = separator + 3
        const languageEnd = data.indexOf(0, languageStart)
        if (languageEnd === -1) fail(`${label} 的 PNG iTXt 语言标签无效`)
        const translatedStart = languageEnd + 1
        const translatedEnd = data.indexOf(0, translatedStart)
        if (translatedEnd === -1) {
          fail(`${label} 的 PNG iTXt 翻译关键字无效`)
        }
        scanText(state, decodeLossy(data.subarray(0, separator)), location)
        scanText(
          state,
          decodeLossy(data.subarray(translatedStart, translatedEnd)),
          location,
        )
        let textBytes = data.subarray(translatedEnd + 1)
        if (flag === 1) textBytes = inflateMetadata(textBytes, label, limits)
        scanText(state, decodeLossy(textBytes), location)
      } else {
        scanExifTiff(state, data, location)
      }
    }
    offset = next
  }
  if (!ended) fail(`${label} 的 PNG 缺少 IEND`)
  if (offset !== bytes.length) fail(`${label} 的 PNG 末尾含多余数据`)
}

function scanJpeg(state, bytes, label) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    fail(`${label} 不是有效的 JPEG`)
  }
  let offset = 2
  let markerCount = 0
  let appIndex = 0
  let ended = false
  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) fail(`${label} 的 JPEG 标记无效`)
    while (offset < bytes.length && bytes[offset] === 0xff) offset += 1
    if (offset >= bytes.length) fail(`${label} 的 JPEG 数据截断`)
    const marker = bytes[offset]
    offset += 1
    if (marker === 0x00) fail(`${label} 的 JPEG 标记无效`)
    markerCount += 1
    if (markerCount > state.limits.maxEntries) {
      fail(`${label} 的 JPEG 段数量超过上限`)
    }
    if (marker === 0xd9) {
      ended = true
      break
    }
    if (marker === 0xd8) fail(`${label} 的 JPEG 含重复 SOI`)
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
    if (offset + 2 > bytes.length) fail(`${label} 的 JPEG 数据截断`)
    const segmentLength = bytes.readUInt16BE(offset)
    if (segmentLength < 2 || offset + segmentLength > bytes.length) {
      fail(`${label} 的 JPEG 段长度无效`)
    }
    const dataStart = offset + 2
    const segmentEnd = offset + segmentLength
    if (marker === 0xda) {
      offset = segmentEnd
      while (offset < bytes.length) {
        if (bytes[offset] !== 0xff) {
          offset += 1
          continue
        }
        const next = bytes[offset + 1]
        if (next === undefined) fail(`${label} 的 JPEG 数据截断`)
        if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) {
          offset += 2
          continue
        }
        if (next === 0xff) {
          offset += 1
          continue
        }
        if (next === 0xd9) {
          offset += 2
          ended = true
          break
        }
        break
      }
      if (ended) break
      continue
    }
    const data = bytes.subarray(dataStart, segmentEnd)
    offset = segmentEnd
    if (marker === 0xfe) {
      appIndex += 1
      scanText(state, decodeLossy(data), `${label}#COM[${appIndex}]`)
    } else if (marker >= 0xe0 && marker <= 0xef) {
      appIndex += 1
      const location = `${label}#APP${marker - 0xe0}[${appIndex}]`
      if (
        marker === 0xe1 &&
        data.subarray(0, 6).toString('latin1') === EXIF_HEADER
      ) {
        scanExifTiff(state, data.subarray(6), location)
      } else if (
        marker === 0xe1 &&
        (data.subarray(0, XMP_HEADER.length).toString('latin1') ===
          XMP_HEADER ||
          data.subarray(0, XMP_EXTENSION_HEADER.length).toString('latin1') ===
            XMP_EXTENSION_HEADER)
      ) {
        scanText(state, decodeLossy(data), location)
      } else if (marker === 0xed) {
        scanText(state, decodeLossy(data), location)
      }
    }
  }
  if (!ended) fail(`${label} 的 JPEG 缺少 EOI`)
  if (offset !== bytes.length) fail(`${label} 的 JPEG 末尾含多余数据`)
}

function readTarString(header, start, length) {
  const raw = header.subarray(start, start + length)
  const end = raw.indexOf(0)
  return raw.subarray(0, end === -1 ? raw.length : end).toString('utf8')
}

function parseTarNumber(header, start, length) {
  const text = header
    .subarray(start, start + length)
    .toString('latin1')
    .replace(/\0.*$/, '')
    .trim()
  if (!text) return 0
  if (!/^[0-7]+$/.test(text)) fail('tar 头数值字段无效')
  return Number.parseInt(text, 8)
}

function isZeroBlock(block) {
  for (const byte of block) {
    if (byte !== 0) return false
  }
  return true
}

function parsePaxRecords(data) {
  const records = {}
  let position = 0
  while (position < data.length) {
    let space = position
    while (space < data.length && data[space] !== 0x20) space += 1
    if (space === data.length) fail('PAX 头格式无效')
    const lengthText = data.toString('ascii', position, space)
    if (!/^\d+$/.test(lengthText)) fail('PAX 头长度无效')
    const recordLength = Number(lengthText)
    const end = position + recordLength
    if (
      !Number.isSafeInteger(recordLength) ||
      recordLength <= 0 ||
      end > data.length ||
      data[end - 1] !== 0x0a
    ) {
      fail('PAX 头记录截断')
    }
    const body = data.toString('utf8', space + 1, end - 1)
    const equals = body.indexOf('=')
    if (equals <= 0) fail('PAX 头记录格式无效')
    const key = body.slice(0, equals)
    const value = body.slice(equals + 1)
    if (key === 'path') {
      records.path = value
    } else if (key === 'linkpath') {
      records.linkpath = value
    } else if (key === 'size') {
      if (!/^\d+$/.test(value)) fail('PAX 头大小字段无效')
      records.size = Number(value)
    }
    position = end
  }
  return records
}

function normalizeEntryPath(name) {
  if (typeof name !== 'string' || !name) fail('归档条目路径为空')
  if (name.includes('\0')) fail('归档条目路径包含非法字符')
  if (name.includes('\\')) fail('归档条目路径包含反斜杠')
  if (name.startsWith('/') || /^[a-z]:/i.test(name)) {
    fail('归档条目路径为绝对路径，已拒绝')
  }
  const parts = []
  for (const segment of name.split('/')) {
    if (!segment || segment === '.') continue
    if (segment === '..') fail('归档条目路径包含上级目录逃逸，已拒绝')
    parts.push(segment)
  }
  if (!parts.length) fail('归档条目路径为空')
  return parts.join('/')
}

function assertSafeRelativePath(value, what) {
  if (typeof value !== 'string' || !value) fail(`${what}路径为空`)
  if (value.includes('\0') || value.includes('\\')) {
    fail(`${what}路径包含非法字符`)
  }
  if (value.startsWith('/') || /^[a-z]:/i.test(value)) {
    fail(`${what}路径为绝对路径，已拒绝`)
  }
  const parts = []
  for (const segment of value.split('/')) {
    if (!segment || segment === '.') continue
    if (segment === '..') fail(`${what}路径包含上级目录逃逸，已拒绝`)
    parts.push(segment)
  }
  if (!parts.length) fail(`${what}路径为空`)
  return parts.join('/')
}

function scanTarBuffer(state, buffer, label, depth) {
  const limits = state.limits
  let offset = 0
  let entryIndex = 0
  let pendingName = null
  let pendingSize = null
  const seenPaths = new Set()
  while (offset < buffer.length) {
    if (offset + 512 > buffer.length) fail(`${label} 的 tar 数据截断`)
    const header = buffer.subarray(offset, offset + 512)
    if (isZeroBlock(header)) {
      for (let index = offset; index < buffer.length; index++) {
        if (buffer[index] !== 0) fail(`${label} 的 tar 结束标记后有多余数据`)
      }
      break
    }
    let checksum = 0
    for (let index = 0; index < 512; index++) {
      const byte = index >= 148 && index < 156 ? 0x20 : header[index]
      checksum += byte
    }
    let expectedChecksum
    try {
      expectedChecksum = parseTarNumber(header, 148, 8)
    } catch {
      fail(`${label} 的 tar 头校验和无效`)
    }
    if (checksum !== expectedChecksum) fail(`${label} 的 tar 头校验失败`)
    const rawName = readTarString(header, 0, 100)
    const magic = header.toString('latin1', 257, 263)
    const prefix = magic.startsWith('ustar')
      ? readTarString(header, 345, 155)
      : ''
    const type = header[156] === 0 ? '0' : String.fromCharCode(header[156])
    const size = parseTarNumber(header, 124, 12)
    if (!Number.isSafeInteger(size) || size < 0) {
      fail(`${label} 的 tar 条目大小无效`)
    }
    offset += 512
    const headerPaddedSize = Math.ceil(size / 512) * 512
    if (headerPaddedSize > limits.maxArchiveBytes) {
      fail(`${label} 的 tar 条目超过大小上限`)
    }
    if (offset + headerPaddedSize > buffer.length) {
      fail(`${label} 的 tar 数据截断`)
    }
    const headerData = buffer.subarray(offset, offset + size)
    if (type === 'L') {
      pendingName = headerData.toString('utf8').replace(/\0+$/, '')
      offset += headerPaddedSize
      continue
    }
    if (type === 'K') {
      offset += headerPaddedSize
      continue
    }
    if (type === 'x' || type === 'g') {
      if (type === 'g') fail(`${label} 含不支持的全局 PAX 头，已拒绝`)
      offset += headerPaddedSize
      scanText(state, decodeLossy(headerData), `${label} PAX头`)
      const records = parsePaxRecords(headerData)
      if (records.path !== undefined) pendingName = records.path
      if (records.size !== undefined) pendingSize = records.size
      continue
    }
    if (type === '1' || type === '2') {
      fail(`${label} 含不支持的链接条目，已拒绝`)
    }
    if (type !== '0' && type !== '5') {
      fail(`${label} 含不支持的 tar 条目类型，已拒绝`)
    }
    const fullName = pendingName ?? (prefix ? `${prefix}/${rawName}` : rawName)
    const entrySize = pendingSize ?? size
    pendingName = null
    pendingSize = null
    if (!Number.isSafeInteger(entrySize) || entrySize < 0) {
      fail(`${label} 的 tar 条目大小无效`)
    }
    if (entrySize > limits.maxEntryBytes) {
      fail(`${label} 的 tar 条目超过大小上限`)
    }
    const paddedSize = Math.ceil(entrySize / 512) * 512
    if (offset + paddedSize > buffer.length) {
      fail(`${label} 的 tar 数据截断`)
    }
    const data = buffer.subarray(offset, offset + entrySize)
    offset += paddedSize
    const normalized = normalizeEntryPath(fullName)
    if (seenPaths.has(normalized)) {
      fail(`${label} 含重复归档条目，已拒绝`)
    }
    seenPaths.add(normalized)
    entryIndex += 1
    if (entryIndex > limits.maxEntries) {
      fail(`${label} 的归档条目数量超过上限`)
    }
    let entryLabel = `${label}!${normalized}`
    const pathIssue = findContentIssue(normalized, state.terms)
    if (pathIssue) {
      addFinding(state, pathIssue.category, `${label} 条目 #${entryIndex} 路径`)
      entryLabel = `${label}!条目#${entryIndex}`
    }
    if (type === '5') continue
    scanBytes(state, data, entryLabel, normalized, depth)
  }
}

function scanTarball(state, bytes, label, depth) {
  const limits = state.limits
  if (depth > limits.maxDepth) {
    fail(`${label} 的嵌套压缩包超过解压深度上限`)
  }
  let tarBuffer
  try {
    tarBuffer = gunzipSync(bytes, { maxOutputLength: limits.maxArchiveBytes })
  } catch {
    fail(`${label} 无法解压或超过解压大小上限`)
  }
  state.totalBytes += tarBuffer.length
  if (state.totalBytes > limits.maxTotalBytes) {
    fail('扫描数据总量超过上限，已中止')
  }
  scanTarBuffer(state, tarBuffer, label, depth)
}

function scanBytes(state, bytes, label, name, depth) {
  const limits = state.limits
  const lower = name.toLowerCase()
  const ext = posix.extname(lower)
  let data = bytes
  let scanLabel = label
  if (state.tailBytes && ext === '.log' && data.length > state.tailBytes) {
    data = data.subarray(data.length - state.tailBytes)
    scanLabel = `${label}（尾部）`
  }
  state.totalBytes += data.length
  if (state.totalBytes > limits.maxTotalBytes) {
    fail('扫描数据总量超过上限，已中止')
  }
  state.units += 1
  if (lower.endsWith('.tar.gz') || ext === '.tgz') {
    scanTarball(state, data, scanLabel, depth + 1)
    return
  }
  if (
    data.length >= PNG_SIGNATURE.length &&
    data.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
  ) {
    scanPng(state, data, scanLabel)
    return
  }
  if (
    data.length >= 3 &&
    data[0] === 0xff &&
    data[1] === 0xd8 &&
    data[2] === 0xff
  ) {
    scanJpeg(state, data, scanLabel)
    return
  }
  if (ext === '.png' || ext === '.jpg' || ext === '.jpeg') {
    fail(`${scanLabel} 图片头无效，已拒绝`)
  }
  if (ext === '.map') {
    scanJson(state, data, scanLabel, { sourceMap: true })
    return
  }
  if (ext === '.json') {
    scanJson(state, data, scanLabel)
    return
  }
  if (ext === '.jsonl' || ext === '.ndjson') {
    scanJsonLines(state, data, scanLabel)
    return
  }
  if (
    TEXT_EXTENSIONS.has(ext) ||
    (ext === '' && NO_EXTENSION_TEXT.has(posix.basename(lower)))
  ) {
    scanText(state, decodeUtf8(data, scanLabel), scanLabel, {
      licenseCredits: LICENSE_CREDIT_FILE_NAMES.includes(posix.basename(lower)),
    })
    return
  }
  fail(`${scanLabel} 为不支持的格式，已拒绝扫描`)
}

function validateDigest(value) {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) {
    fail('期望 sha256 摘要格式无效')
  }
}

function addExpected(map, resolved, digest, display) {
  validateDigest(digest)
  const existing = map.get(resolved)
  if (existing) {
    if (existing.digest !== digest) {
      fail('摘要期望冲突，已中止')
    }
    return
  }
  map.set(resolved, { digest, display })
}

function loadManifest(manifestPath, cwd) {
  const absolute = resolve(cwd, manifestPath)
  let content
  try {
    content = readFileSync(absolute, 'utf8')
  } catch {
    fail('无法读取摘要清单，已中止')
  }
  let data
  try {
    data = JSON.parse(content)
  } catch {
    fail('摘要清单不是有效 JSON')
  }
  if (
    !data ||
    typeof data !== 'object' ||
    !Array.isArray(data.files) ||
    data.files.length === 0
  ) {
    fail('摘要清单缺少 files 列表')
  }
  const baseDir = dirname(absolute)
  const map = new Map()
  for (const entry of data.files) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      typeof entry.path !== 'string' ||
      typeof entry.sha256 !== 'string'
    ) {
      fail('摘要清单条目格式无效')
    }
    const relativePath = assertSafeRelativePath(entry.path, '摘要清单')
    const resolved = resolve(baseDir, relativePath)
    const rel = relative(baseDir, resolved)
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
      fail('摘要清单路径逃逸，已拒绝')
    }
    addExpected(map, resolved, entry.sha256, relativePath)
  }
  return map
}

function addExpectations(map, expectations, cwd) {
  for (const raw of expectations) {
    const equals = raw.lastIndexOf('=')
    if (equals <= 0 || equals === raw.length - 1) {
      fail('--expect 参数格式应为 path=sha256')
    }
    const pathValue = raw.slice(0, equals)
    const digest = raw.slice(equals + 1)
    validateDigest(digest)
    addExpected(map, resolve(cwd, pathValue), digest, pathValue)
  }
}

function safeDisplay(input, cwd) {
  const resolved = resolve(cwd, input)
  const rel = relative(cwd, resolved)
  if (rel && !rel.startsWith('..') && !isAbsolute(rel)) return rel
  return basename(resolved) || '.'
}

function collectInputs(inputs, cwd, state) {
  const limits = state.limits
  const files = []
  const walk = (resolved, display, fallback) => {
    let stats
    try {
      stats = lstatSync(resolved)
    } catch {
      fail(`${fallback}，已中止`)
    }
    if (stats.isSymbolicLink()) {
      fail('输入包含符号链接，已拒绝')
    }
    if (stats.isDirectory()) {
      let names
      try {
        names = readdirSync(resolved)
      } catch {
        fail('无法读取输入目录，已中止')
      }
      names.sort()
      for (const name of names) {
        walk(join(resolved, name), join(display, name), '无法读取输入文件')
      }
      return
    }
    if (!stats.isFile()) {
      fail('输入不是普通文件或目录，已拒绝')
    }
    if (files.length >= limits.maxFiles) {
      fail('输入文件数量超过上限，已中止')
    }
    files.push({ resolved, display })
  }
  for (let currentRoot = 0; currentRoot < inputs.length; currentRoot++) {
    const input = inputs[currentRoot]
    const resolved = resolve(cwd, input)
    const display = safeDisplay(input, cwd)
    walk(resolved, display, `无法读取输入第 ${currentRoot + 1} 项`)
  }
  return files
}

function hashFile(path) {
  const hash = createHash('sha256')
  const fd = openSync(path, 'r')
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024)
    let position = 0
    for (;;) {
      const read = readSync(fd, buffer, 0, buffer.length, position)
      if (!read) break
      hash.update(buffer.subarray(0, read))
      position += read
    }
  } finally {
    closeSync(fd)
  }
  return hash.digest('hex')
}

function readTail(path, size, tailBytes) {
  const start = Math.max(0, size - tailBytes)
  const length = size - start
  const buffer = Buffer.allocUnsafe(length)
  const fd = openSync(path, 'r')
  try {
    let read = 0
    while (read < length) {
      const count = readSync(fd, buffer, read, length - read, start + read)
      if (!count) break
      read += count
    }
    if (read !== length) fail('日志尾部读取不完整，已中止')
  } finally {
    closeSync(fd)
  }
  return buffer
}

function readInputFile(resolved, label, limits, tailBytes) {
  let stats
  try {
    stats = lstatSync(resolved)
  } catch {
    fail(`${label} 无法读取，已中止`)
  }
  if (stats.isSymbolicLink()) fail(`${label} 是符号链接，已拒绝`)
  if (!stats.isFile()) fail(`${label} 不是普通文件，已拒绝`)
  const isLog = extname(resolved).toLowerCase() === '.log'
  try {
    if (stats.size > limits.maxInputBytes) {
      if (!(isLog && tailBytes)) {
        fail(`${label} 超过单文件大小上限，已中止`)
      }
      const sha256 = hashFile(resolved)
      const bytes = readTail(resolved, stats.size, tailBytes)
      return { sha256, bytes, tail: true, size: stats.size }
    }
    let bytes = readFileSync(resolved)
    if (bytes.length > limits.maxInputBytes) {
      fail(`${label} 超过单文件大小上限，已中止`)
    }
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    let tail = false
    if (isLog && tailBytes && bytes.length > tailBytes) {
      bytes = bytes.subarray(bytes.length - tailBytes)
      tail = true
    }
    return { sha256, bytes, tail, size: stats.size }
  } catch (error) {
    if (error instanceof PrivacyScanError) throw error
    fail(`${label} 读取失败，已中止`)
  }
}

export function scanArtifacts(options = {}) {
  const cwd = resolve(options.cwd ?? process.cwd())
  const limits = { ...DEFAULT_LIMITS, ...(options.limits ?? {}) }
  validateLimits(limits)
  const terms =
    options.terms ?? loadTerms({ cwd, termsFile: options.termsFile })
  const state = createState(terms, limits)
  if (options.tailBytes !== undefined) {
    if (!Number.isSafeInteger(options.tailBytes) || options.tailBytes <= 0) {
      fail('--tail-bytes 必须是正整数')
    }
    state.tailBytes = options.tailBytes
  }
  try {
    let expected = new Map()
    let files
    if (options.manifest) {
      const positional = options.inputs ?? []
      if (positional.length) {
        fail('摘要清单模式不接受额外的路径参数')
      }
      expected = loadManifest(options.manifest, cwd)
      const extra = new Map()
      addExpectations(extra, options.expects ?? [], cwd)
      for (const [resolved, entry] of extra) {
        if (!expected.has(resolved)) {
          fail('存在指向未参与扫描路径的摘要期望，已中止')
        }
        addExpected(expected, resolved, entry.digest, entry.display)
      }
      files = [...expected.entries()]
        .map(([resolved, entry]) => ({
          resolved,
          display: entry.display,
        }))
        .sort((left, right) => left.resolved.localeCompare(right.resolved))
    } else {
      const positional = options.inputs ?? []
      if (!positional.length) fail('未提供待扫描路径')
      addExpectations(expected, options.expects ?? [], cwd)
      files = collectInputs(positional, cwd, state)
    }
    const fileSet = new Set(files.map(file => file.resolved))
    for (const key of expected.keys()) {
      if (!fileSet.has(key)) {
        fail('存在指向未参与扫描路径的摘要期望，已中止')
      }
    }
    for (let index = 0; index < files.length; index++) {
      const { resolved, display } = files[index]
      let label = display
      const name = basename(resolved)
      const pathIssue = findContentIssue(display, state.terms)
      if (pathIssue) {
        addFinding(state, pathIssue.category, `输入 #${index + 1} 路径`)
        label = `输入 #${index + 1}`
      }
      const result = readInputFile(
        resolved,
        label,
        limits,
        state.tailBytes || undefined,
      )
      const expectation = expected.get(resolved)
      if (expectation && expectation.digest !== result.sha256) {
        fail(`${label} 的 sha256 与期望摘要不符，已中止`)
      }
      state.inputs.push({
        path: label,
        sha256: result.sha256,
        bytes: result.size,
      })
      const scanLabel = result.tail ? `${label}（尾部）` : label
      scanBytes(state, result.bytes, scanLabel, name, 0)
    }
    return {
      ok: state.findings.length === 0,
      findings: state.findings,
      inputs: state.inputs,
      units: state.units,
    }
  } catch (error) {
    if (error instanceof PrivacyScanError) {
      error.partial = {
        findings: state.findings,
        inputs: state.inputs,
        units: state.units,
      }
    }
    throw error
  }
}

const USAGE = `用法：node scripts/privacy/scan-artifacts.mjs [选项] <路径...>

扫描 npm tarball（.tgz）、source map、静态站 HTML/JS/CSS、JSON/文本报告、
日志、PNG/JPEG 文本元数据；命中时只输出类别与位置，绝不回显命中值。

选项：
  --terms-file <文件>       指定私有词表（默认读取 git config privacy.termsFile）
  --manifest <文件>         摘要清单 JSON：{ files: [{ path, sha256 }] }
  --expect <路径>=<sha256>  校验输入文件摘要，可重复
  --tail-bytes <字节>       仅对 .log 文件扫描末尾指定字节（显式尾部模式）
  --json                    输出机器可读报告（同样不含命中值）
  --max-input-bytes <n>     单个顶层输入字节上限
  --max-entry-bytes <n>     单个归档条目字节上限
  --max-total-bytes <n>     解压/扫描数据总量上限
  --max-archive-bytes <n>   单个压缩包解压后字节上限
  --max-metadata-bytes <n>  图片元数据单块字节上限
  --max-entries <n>         归档/图片条目数量上限
  --max-files <n>           输入文件数量上限
  --help                    显示本帮助
`

const LIMIT_FLAGS = {
  '--max-input-bytes': 'maxInputBytes',
  '--max-entry-bytes': 'maxEntryBytes',
  '--max-total-bytes': 'maxTotalBytes',
  '--max-archive-bytes': 'maxArchiveBytes',
  '--max-metadata-bytes': 'maxMetadataBytes',
  '--max-entries': 'maxEntries',
  '--max-files': 'maxFiles',
}

function parsePositiveInteger(value, flag) {
  if (!/^\d+$/.test(value)) fail(`${flag} 需要正整数`)
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    fail(`${flag} 需要正整数`)
  }
  return parsed
}

function parseArgs(argv) {
  const options = { inputs: [], expects: [], limits: {} }
  let cursor = 0
  while (cursor < argv.length) {
    const arg = argv[cursor]
    if (arg === '--') {
      options.inputs.push(...argv.slice(cursor + 1))
      break
    }
    if (arg === '--help' || arg === '-h') {
      options.help = true
      cursor += 1
      continue
    }
    if (arg === '--json') {
      options.json = true
      cursor += 1
      continue
    }
    if (
      arg === '--terms-file' ||
      arg === '--manifest' ||
      arg === '--expect' ||
      arg === '--tail-bytes'
    ) {
      const value = argv[cursor + 1]
      if (value === undefined) fail(`${arg} 缺少参数值`)
      if (arg === '--terms-file') options.termsFile = value
      else if (arg === '--manifest') options.manifest = value
      else if (arg === '--expect') options.expects.push(value)
      else options.tailBytes = parsePositiveInteger(value, arg)
      cursor += 2
      continue
    }
    if (LIMIT_FLAGS[arg]) {
      const value = argv[cursor + 1]
      if (value === undefined) fail(`${arg} 缺少参数值`)
      options.limits[LIMIT_FLAGS[arg]] = parsePositiveInteger(value, arg)
      cursor += 2
      continue
    }
    if (arg.startsWith('-')) fail(`未知选项 ${arg}`)
    options.inputs.push(arg)
    cursor += 1
  }
  return options
}

export function emitReport(report, json) {
  if (json) {
    const payload = {
      ok: report.ok,
      findings: report.findings,
      inputs: report.inputs,
      units: report.units,
    }
    if (report.error) payload.error = report.error
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`)
    return
  }
  for (const finding of report.findings) {
    process.stderr.write(
      `[privacy-artifact] 命中类别：${finding.category}；位置：${finding.location}\n`,
    )
  }
  if (report.error) {
    process.stderr.write(`[privacy-artifact] 中止：${report.error}\n`)
  }
  const summary = report.ok
    ? '未发现隐私命中'
    : report.error
      ? '扫描中止'
      : '已阻断，发现隐私命中'
  process.stdout.write(
    `[privacy-artifact] ${summary}：输入 ${report.inputs.length} 个，内容单元 ${report.units} 个，命中 ${report.findings.length} 处。\n`,
  )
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
    report = scanArtifacts(options)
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
  emitReport(report, options.json === true)
  process.exitCode = report.error ? 2 : report.findings.length > 0 ? 1 : 0
}

const entry = process.argv[1]
if (entry && import.meta.url === pathToFileURL(entry).href) {
  main()
}
