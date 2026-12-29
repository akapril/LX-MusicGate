import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {once} from 'node:events'
import {createService} from './server.mjs'

// One second of silence, mono PCM16 WAV, 8000 samples/s.
function silence() {
  const data = Buffer.alloc(16044)
  data.write('RIFF', 0)
  data.writeUInt32LE(data.length - 8, 4)
  data.write('WAVEfmt ', 8)
  data.writeUInt32LE(16, 16)
  data.writeUInt16LE(1, 20)
  data.writeUInt16LE(1, 22)
  data.writeUInt32LE(8000, 24)
  data.writeUInt32LE(16000, 28)
  data.writeUInt16LE(2, 32)
  data.writeUInt16LE(16, 34)
  data.write('data', 36)
  data.writeUInt32LE(data.length - 44, 40)
  return data
}
const row = {id:'demo', title:'静音', artist:'测试', duration:1, format:'wav', year:2026,
  bitRate:128, album:'示例', links:[{source:'kw',sourceId:'t1'}]}
const media = '/v1/tracks/demo/stream'
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'authorized-example-'))
  t.after(() => rmSync(dir, {recursive:true, force:true}))
  const audioDir = join(dir, 'files')
  const tokenPath = join(dir, 'token')
  const manifestPath = join(dir, 'tracks.json')
  const paths = {audioDir, manifestPath, tokenPath}
  const token = randomBytes(32).toString('base64')
  const file = join(audioDir, 'demo.wav')
  const data = silence()
  const write = tracks => writeFileSync(manifestPath, JSON.stringify({tracks}))
  mkdirSync(audioDir)
  writeFileSync(file, data)
  writeFileSync(tokenPath, token + '\n', {mode:0o600})
  write([{...row, unused:'private'}])
  return {paths, write, token, file, data}
}
async function run(t) {
  const f = fixture(t)
  const server = createService(f.paths)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => {
    server.close(resolve)
    server.closeAllConnections()
  }))
  const base = 'http://127.0.0.1:' + server.address().port
  const request = (path, headers = {}, method = 'GET') =>
    fetch(base + path, {headers:{Authorization:'Bearer ' + f.token, ...headers}, method})
  return {...f, request, base}
}

test('catalog and stream both require credentials, no private fields or unlisted files', async t => {
  const {request, base, data, paths} = await run(t)
  for (const path of ['/v1/tracks', media]) {
    assert.equal((await fetch(base + path)).status, 401)
    assert.equal((await request(path, {Authorization:'Bearer wrong'})).status, 401)
    assert.equal((await request(path, {}, 'POST')).status, 405)
  }
  const response = await request('/v1/tracks')
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), {tracks:[{...row, size:data.length}]})
  writeFileSync(join(paths.audioDir, 'other.wav'), data)
  for (const path of ['/v1/tracks/other/stream', media + '?url=x', '/v1/tracks/..%2Ftoken/stream'])
    assert.equal((await request(path)).status, 404)
})

test('full GET, HEAD and single byte ranges match file bytes', async t => {
  const {request, data} = await run(t)
  for (const method of ['GET','HEAD']) {
    const response = await request(media, {}, method)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-type'), 'audio/wav')
    assert.equal(response.headers.get('content-length'), String(data.length))
    assert.equal(response.headers.get('accept-ranges'), 'bytes')
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), method === 'HEAD' ? Buffer.alloc(0) : data)
    for (const [range, start, end] of [['0-0',0,0], ['8-19',8,19], ['-8',16036,16043],
      ['16000-',16000,16043], ['16000-99999',16000,16043], ['-99999',0,16043]]) {
      const result = await request(media, {Range:'bytes=' + range}, method)
      assert.equal(result.status, 206)
      assert.equal(result.headers.get('content-range'), 'bytes ' + start + '-' + end + '/' + data.length)
      assert.equal(result.headers.get('content-length'), String(end - start + 1))
      const bytes = Buffer.from(await result.arrayBuffer())
      assert.deepEqual(bytes, method === 'HEAD' ? Buffer.alloc(0) : data.subarray(start, end + 1))
    }
    for (const range of ['0-1,5-6','-0','16044-','2-1','-']) {
      const result = await request(media, {Range:'bytes=' + range}, method)
      assert.equal(result.status, 416)
      assert.equal(result.headers.get('content-range'), 'bytes */' + data.length)
    }
  }
})

test('invalid catalog entries, duplicate links, unsafe files and tokens fail closed', t => {
  const {write, paths, file, data} = fixture(t)
  const invalid = () => assert.throws(() => createService(paths))
  for (const extra of [{id:'..'}, {format:'exe'}, {size:1}, {duration:0}, {duration:2.1},
    {year:999}, {bitRate:100001}, {title:''}, {artist:'A\nB'}, {album:'x'.repeat(257)},
    {links:[{source:'xx', sourceId:'1'}]}, {links:[{source:'tx', sourceId:'a/b'}]}]) {
    write([{...row, ...extra}])
    invalid()
  }
  write([row, row])
  invalid()
  writeFileSync(join(paths.audioDir, 'another.wav'), data)
  write([row, {...row, id:'another'}])
  invalid()
  write([row])
  chmodSync(paths.tokenPath, 0o644)
  invalid()
  chmodSync(paths.tokenPath, 0o600)
  rmSync(file)
  symlinkSync(paths.tokenPath, file)
  invalid()
})

test('replaced audio files and symlinks are never streamed', async t => {
  const {request, paths, file} = await run(t)
  writeFileSync(file, 'modified')
  assert.equal((await request(media)).status, 409)
  rmSync(file)
  symlinkSync(paths.tokenPath, file)
  const response = await request(media)
  assert.equal(response.status, 503)
  assert.equal(await response.text(), '')
})
