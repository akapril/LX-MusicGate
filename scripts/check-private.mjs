import {readFileSync} from 'node:fs'
import {createHash,randomBytes} from 'node:crypto'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
const base=process.argv[2]||'http://127.0.0.1:18726'
const pw=JSON.parse(readFileSync('secret.json')).MUSIC_PASS
async function call(a,params={},headers={}){
 const s=randomBytes(10).toString('hex'),t=createHash('md5').update(pw+s).digest('hex')
 return fetch(base+'/rest/'+a+'.view?'+new URLSearchParams({v:'1.16.1',c:'lx-test',u:'lx',f:'json',s,t,...params}),{headers,redirect:'error',signal:AbortSignal.timeout(15000)})
}
async function data(a,p){return (await (await call(a,p)).json())['subsonic-response']}
import {directTracks} from '../src/providers/direct-source.js'
import {library} from '../src/library/local-library.mjs'
const lib=library()
await lib.refresh()
const expected=lib.tracks()
assert(expected.length>0)
assert.equal((await data('search3',{query:'私人曲库',t:'bad'})).error.code,40)
const tracks=[]
for(let songOffset=0;;songOffset+=500){
 const {song}=(await data('search3',{query:'',songOffset,songCount:'500'})).searchResult3
 tracks.push(...song)
 if(song.length<500)break
}
assert(!JSON.stringify(tracks).includes('/Users/'))
assert.deepEqual(tracks.filter(s=>!s.id.startsWith('lx-')&&!s.id.startsWith('svc-')).map(s=>s.id).sort(),
  ['s1','live','live-1910','redirect-1910',...directTracks.map(s=>s.id),...expected.map(s=>s.id)].sort())
for(const track of expected){
 const {id,title}=track
 const hits=(await data('search3',{query:title,scope:'local'})).searchResult3.song
 assert(hits.some(s=>s.id===id))
 const displayed=title==='Auld Lang Syne'&&track.album==='友谊地久天长 · Indestructible Record 1267'
   ?'友谊地久天长 (Auld Lang Syne) (MP3)':title
 assert.equal((await data('getSong',{id})).song.title,displayed)
 assert.equal(hits.find(s=>s.id===id).title,displayed)
 const resp=await call('stream',{id})
 assert.equal(resp.status,200)
 const body=Buffer.from(await resp.arrayBuffer())
 assert.equal(body.length,track.size)
 const ff=spawnSync('ffmpeg',['-v','error','-xerror','-i','pipe:0','-f','null','-'],{input:body})
 assert.equal(ff.status,0)
 const range=await call('stream',{id},{Range:'bytes=5000-9050'})
 assert.equal(range.status,206)
 assert.deepEqual(Buffer.from(await range.arrayBuffer()),body.subarray(5000,9051))
 console.log('PASS',track.suffix,track.duration,'s',track.size,'bytes')
}
console.log('private library verified',expected.length)
