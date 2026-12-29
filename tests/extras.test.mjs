import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,realpath,rm,writeFile,unlink,symlink,link,mkdir} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {execFileSync} from 'node:child_process'
import {ffmpeg} from '../src/shared/ffmpeg.mjs'
import {hasCover,readExtra} from '../src/library/extras.mjs'

function encode(...args){
 return execFileSync(ffmpeg,['-nostdin','-v','error',...args],{timeout:5000})
}
async function fixture(t){
 const root=await mkdtemp(join(await realpath(tmpdir()),'lx-test-extras-'))
 t.after(()=>rm(root,{recursive:true,force:true}))
 const stem=join(root,'试听')
 const file=stem+'.mp3'
 // Synthesized silence only. The fixture does not depend on any music library.
 encode('-f','lavfi','-i','anullsrc=r=8000:cl=mono','-t','0.1',file)
 const read=(action,params={},files=[file])=>readExtra(action,new URLSearchParams({artist:'测试',title:'试听',...params}),files)
 return {root,stem,file,read}
}
const solid=codec=>encode('-f','lavfi','-i','color=blue:size=40x20','-frames:v','1','-c:v',codec,'-f','image2pipe','pipe:1')
async function dimensions(response){
 assert.equal(response?.status,200)
 assert.equal(response.headers.get('X-Content-Type-Options'),'nosniff')
 assert.equal(response.headers.get('Content-Type'),'image/png')
 const bytes=Buffer.from(await response.arrayBuffer())
 assert.equal(bytes.length,+response.headers.get('Content-Length'))
 assert.equal(bytes.toString('hex',0,8),'89504e470d0a1a0a')
 return [bytes.readUInt32BE(16),bytes.readUInt32BE(20)]
}

test('lyrics prefer LRC, preserve text, split repeated tags and keep offsets in milliseconds',async t=>{
 const {file,stem,read}=await fixture(t)
 const text='[ti:测试]\n[offset:-200]\n[00:02.05][00:01.2]甲 & 乙\n[00:01.006]丙\n[12:03]丁'
 await writeFile(stem+'.txt','备用文本')
 await writeFile(stem+'.lrc','\ufeff'+text.replaceAll('\n','\r\n'))
 assert.deepEqual((await read('getLyrics',{},[stem+'-missing.mp3',file])).lyrics,{artist:'测试',title:'试听',value:text})
 const result=await read('getLyricsBySongId')
 assert.deepEqual(result.lyricsList.structuredLyrics,[{displayArtist:'测试',displayTitle:'试听',lang:'und',offset:-200,synced:true,
   line:[{start:1006,value:'丙'},{start:1200,value:'甲 & 乙'},{start:2050,value:'甲 & 乙'},{start:723000,value:'丁'}]}])
})
test('plain text, UTF-16 BOM, fallback after malformed/oversized files and empty files',async t=>{
 const {stem,read}=await fixture(t)
 assert.equal(await read('getLyrics'),null)
 await writeFile(stem+'.txt',Buffer.from('\ufeff甲\r\n乙','utf16le'))
 await writeFile(stem+'.lrc',Buffer.alloc(1024*1024,65))
 const plain=(await read('getLyricsBySongId')).lyricsList.structuredLyrics[0]
 assert.equal(plain.synced,false)
 assert.deepEqual(plain.line,[{value:'甲'},{value:'乙'}])
 await writeFile(stem+'.lrc',Buffer.from([0x00,0xff,0x00]))
 assert.equal((await read('getLyrics')).lyrics.value,'甲\n乙')
 await writeFile(stem+'.txt','  ')
 assert.equal(await read('getLyrics'),null)
})
test('never use request fields as paths or follow symlinks to lyrics, covers, audio or parent directories',async t=>{
 const {stem,file,root,read}=await fixture(t)
 const target=join(root,'other.txt')
 await writeFile(target,'private')
 await symlink(target,stem+'.txt')
 await link(target,stem+'.lrc')
 const picture=join(root,'other.png')
 await writeFile(picture,solid('png'))
 await symlink(picture,stem+'.png')
 assert.equal(await read('getLyrics',{title:'other',id:target}),null)
 assert.equal(await read('getCoverArt',{id:picture}),null)
 assert.equal(await hasCover(file),false)
 await symlink(file,stem+'-linked.mp3')
 await writeFile(stem+'-linked.txt','private link')
 await unlink(stem+'.txt')
 await writeFile(stem+'.txt','private')
 await symlink(root,join(root,'linked'))
 await mkdir(join(root,'sub'))
 for(const path of [stem+'-linked.mp3',root+'/linked/试听.mp3',root+'/sub/../试听.mp3','试听.mp3','file://'+file,'https://example.invalid/试听.mp3']){
   assert.equal(await read('getLyrics',{},[path]),null)
 }
 assert.equal(await read('unknown'),null)
})
test('bounded art respects basename before cover.jpg and supports PNG, WebP and JPEG',async t=>{
 const {root,file,stem,read}=await fixture(t)
 assert.equal(await hasCover(file),false)
 await writeFile(join(root,'cover.jpg'),solid('mjpeg'))
 assert.equal(await hasCover(file,false),true)
 assert.deepEqual(await dimensions(await read('getCoverArt',{size:16})),[16,8])
 await writeFile(stem+'.webp',Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA','base64'))
 assert.deepEqual(await dimensions(await read('getCoverArt')),[1,1])
 await writeFile(stem+'.png',solid('png'))
 await writeFile(stem+'.jpg','<html>invalid</html>')
 assert.deepEqual(await dimensions(await read('getCoverArt',{size:20})),[20,10])
})
test('attached picture is readable via a verified audio descriptor without a sidecar',async t=>{
 const {file,root,read}=await fixture(t)
 const picture=join(root,'test.png')
 const embedded=join(root,'embedded.mp3')
 await writeFile(picture,solid('png'))
 encode('-i',file,'-i',picture,'-map','0:a','-map','1:v','-c','copy','-disposition:v:0','attached_pic',embedded)
 await unlink(picture)
 assert.equal(await hasCover(embedded),true)
 assert.deepEqual(await dimensions(await read('getCoverArt',{size:12},[file,embedded])),[12,6])
})

test('concurrent thumbnails wait for bounded workers instead of failing when the album grid opens',async t=>{
 const {stem,read}=await fixture(t)
 await writeFile(stem+'.png',solid('png'))
 const thumbnails=await Promise.all(Array.from({length:10},()=>read('getCoverArt',{size:18})))
 const sizes=await Promise.all(thumbnails.map(dimensions))
 assert(sizes.every(([w,h])=>w===18&&h===9))
})
