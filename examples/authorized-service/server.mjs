import {createServer} from 'node:http'
import {constants, lstatSync, readFileSync, realpathSync, statSync} from 'node:fs'
import {open} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {timingSafeEqual} from 'node:crypto'
import {pipeline} from 'node:stream/promises'

const types = new Map(Object.entries({
  mp3:'audio/mpeg', m4a:'audio/mp4', flac:'audio/flac',
  ogg:'audio/ogg', opus:'audio/ogg', wav:'audio/wav', aac:'audio/aac'
}))
const limit = 4 * 1024 * 1024
const validId = /^[A-Za-z0-9_-]{1,100}$/
const validSourceId = /^[A-Za-z0-9_-]{1,160}$/
const integer = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max
const label = s => typeof s === 'string' && s.trim() && s.length <= 256 && !/[\x00-\x1f\x7f]/.test(s)
function requireValid(ok, message) {
  if (!ok) throw new Error(message)
}
function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino
}

function readToken(path) {
  const info = lstatSync(path)
  requireValid(info.isFile() && info.nlink === 1 && !(info.mode & 0o077) &&
    info.uid === process.getuid() && info.size <= 4098, '请确认令牌文件归自己所有，权限为 0600。')
  const value = readFileSync(path, 'utf8').replace(/\r?\n$/, '')
  requireValid(value.length <= 4096 && /^[A-Za-z0-9._~+/-]+=*$/.test(value), '令牌格式有误。')
  return {bytes: Buffer.from(value), info}
}

function loadTracks(dir, path, tokenInfo) {
  const root = realpathSync(dir)
  const manifest = lstatSync(path)
  requireValid(statSync(root).isDirectory() && manifest.isFile() && manifest.size <= limit, '请检查音频目录和清单大小。')
  const {tracks} = JSON.parse(readFileSync(path, 'utf8'))
  requireValid(Array.isArray(tracks) && tracks.length <= 5000, 'tracks 必须为不超过 5000 首的数组。')
  const files = new Map()
  const links = new Set()
  const catalog = tracks.map((row, index) => {
    const check = ok => requireValid(ok, '清单第 ' + (index + 1) + ' 首的字段、文件或关联有误。')
    check(row && typeof row === 'object')
    const {id, title, artist, duration, format} = row
    check(typeof id === 'string' && validId.test(id) && !files.has(id))
    check(label(title) && label(artist) && integer(duration, 1, 86400) && types.has(format))
    // Only serve the exact file named by an approved id and extension.
    const file = join(root, id + '.' + format)
    const info = lstatSync(file)
    check(info.isFile() && info.nlink === 1 && !sameFile(info, tokenInfo) && !sameFile(info, manifest))
    check(integer(info.size, 1, Number.MAX_SAFE_INTEGER))
    if ('size' in row) check(row.size === info.size)
    files.set(id, {file, info, type:types.get(format)})
    const item = {id, title:title.trim(), artist:artist.trim(), duration, format, size:info.size}
    if ('album' in row) {
      check(label(row.album))
      item.album = row.album.trim()
    }
    if ('year' in row) {
      check(integer(row.year, 1000, 9999))
      item.year = row.year
    }
    if ('bitRate' in row) {
      check(integer(row.bitRate, 1, 100000))
      item.bitRate = row.bitRate
    }
    if ('links' in row) {
      check(Array.isArray(row.links) && row.links.length <= 10)
      item.links = row.links.map(link => {
        check(link && ['kw', 'tx', 'kg'].includes(link.source) &&
          typeof link.sourceId === 'string' && validSourceId.test(link.sourceId))
        const key = link.source + ':' + link.sourceId
        check(!links.has(key))
        links.add(key)
        return {source:link.source, sourceId:link.sourceId}
      })
    }
    return item
  })
  const json = Buffer.from(JSON.stringify({tracks:catalog}))
  requireValid(json.length <= limit, '曲目接口响应超过 4 MiB。')
  return {files, json}
}

function interval(value, size) {
  if (value === undefined) return {start:0, end:size - 1}
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value)
  if (!match || (!match[1] && !match[2])) return null
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1
  return start <= end ? {start, end} : null
}

async function streamFile(req, res, {file, info, type}) {
  const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const now = await fd.stat()
    if (!now.isFile() || !sameFile(now, info) || now.nlink !== 1 ||
        now.size !== info.size || now.mtimeMs !== info.mtimeMs) {
      return res.writeHead(409).end()
    }
    const {size} = info
    res.setHeader('Accept-Ranges', 'bytes')
    const range = interval(req.headers.range, size)
    if (!range) return res.writeHead(416, {'Content-Range':'bytes */' + size, 'Content-Length':0}).end()
    const {start, end} = range
    if (req.headers.range) res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + size)
    res.writeHead(req.headers.range ? 206 : 200, {'Content-Type':type, 'Content-Length':end - start + 1})
    if (req.method === 'HEAD') return res.end()
    await pipeline(fd.createReadStream({start, end, autoClose:false}), res)
  } finally {
    await fd.close()
  }
}

export function createService({audioDir, manifestPath, tokenPath}) {
  const token = readToken(tokenPath)
  const {files, json} = loadTracks(audioDir, manifestPath, token.info)
  return createServer((req, res) => {
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    const auth = req.headersDistinct.authorization || []
    const bearer = auth.length === 1 && /^Bearer +([A-Za-z0-9._~+/-]+=*)$/i.exec(auth[0])
    const supplied = Buffer.from(bearer ? bearer[1] : '')
    if (supplied.length !== token.bytes.length || !timingSafeEqual(supplied, token.bytes))
      return res.writeHead(401, {'WWW-Authenticate':'Bearer'}).end()
    if (req.url === '/v1/tracks') {
      if (req.method !== 'GET') return res.writeHead(405, {Allow:'GET'}).end()
      return res.writeHead(200, {'Content-Type':'application/json; charset=utf-8', 'Content-Length':json.length}).end(json)
    }
    const match = /^\/v1\/tracks\/([A-Za-z0-9_-]{1,100})\/stream$/.exec(req.url)
    const item = match && files.get(match[1])
    if (!item) return res.writeHead(404).end()
    if (!['GET', 'HEAD'].includes(req.method)) return res.writeHead(405, {Allow:'GET, HEAD'}).end()
    streamFile(req, res, item).catch(() => {
      if (res.headersSent) return res.destroy()
      res.writeHead(503).end()
    })
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [audioDir, manifestPath, tokenPath, port = '18736'] = process.argv.slice(2)
  if (!tokenPath || process.argv.length > 6 || !integer(Number(port), 1, 65535)) {
    console.error('用法：node server.mjs <音频目录> <清单路径> <私有令牌文件> [端口]')
    process.exitCode = 1
  } else {
    try {
      const server = createService({audioDir, manifestPath, tokenPath})
      server.on('error', () => {
        console.error('监听失败，请检查端口。')
        process.exitCode = 1
      })
      server.listen(Number(port), '127.0.0.1', () => console.log('已监听 http://127.0.0.1:' + server.address().port))
    } catch (error) {
      // Do not echo manifest contents, tokens, or paths on startup errors.
      console.error(error.constructor === Error && !error.code ? error.message : '启动失败，请检查文件、清单和权限。')
      process.exitCode = 1
    }
  }
}
