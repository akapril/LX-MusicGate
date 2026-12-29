import test from 'node:test'
import assert from 'node:assert/strict'
import {realpath,mkdtemp,rm,writeFile,readFile,symlink,unlink,copyFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {library} from '../src/library/local-library.mjs'

test('local file indexing, refresh, symlink rejection, ranges and disappearance',async t=>{
 const dir=await mkdtemp(join(await realpath(tmpdir()),'test-lx-'))
 t.after(()=>rm(dir,{recursive:true,force:true}))
 const lib=library([dir])
 await lib.refresh()
 assert.equal(lib.tracks().length,0)
 const song=join(dir,'歌手 - 测试.MP3')
 const data=await readFile('assets/sample.mp3')
 await copyFile('assets/sample.mp3',song)
 await symlink(song,join(dir,'fake.mp3'))
 await writeFile(join(dir,'bad.flac'),'broken file')
 await lib.refresh()
 assert.equal(lib.tracks().length,1)
 const row=lib.tracks()[0]
 assert.equal(row.suffix,'mp3')
 assert(!JSON.stringify(row).includes(dir))
 const req=(range,method='GET')=>new Request('http://localhost',{method,headers:range?{Range:range}:{}})
 assert.equal(await lib.stream(req(),'../secret.json'),null)
 const head=await lib.stream(req(null,'HEAD'),row.id)
 assert.equal(head.body,null)
 assert.equal(+head.headers.get('content-length'),data.length)
 assert.equal((await lib.stream(req('bytes=-0'),row.id)).status,416)
 const part=await lib.stream(req('bytes=10-34'),row.id)
 assert.deepEqual(Buffer.from(await part.arrayBuffer()),data.subarray(10,35))
 await unlink(song)
 await symlink(join(process.cwd(),'assets/sample.mp3'),song)
 assert.equal(await lib.stream(req(),row.id),null)
 await lib.refresh()
 assert.equal(lib.tracks().length,0)
})
