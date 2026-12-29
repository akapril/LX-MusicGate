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
assert.equal((await data('ping',{t:'wrong'})).error.code,40)
assert.equal((await data('ping')).status,'ok')
assert.match(await (await call('ping',{f:'xml'})).text(),/status="ok"/)
const result=await data('search3',{query:'棒球'})
const id=result.searchResult3.song[0].id
assert.equal((await data('getAlbum',{id:'a1'})).album.song[0].id,id)
console.log('PASS auth JSON XML search album')
const b=Buffer.from(await (await call('stream',{id})).arrayBuffer())
assert(b.equals(readFileSync('assets/sample.mp3')))
const ff=spawnSync('ffmpeg',['-v','error','-xerror','-i','pipe:0','-progress','pipe:1','-f','null','-'],{input:b})
assert.equal(ff.status,0);console.log('PASS MP3',b.length,ff.stdout.toString().match(/out_time=([^\n]+)/g).at(-1))
for(const [range,start,end] of [['4096-8191',4096,8192],['-300',b.length-300,b.length],['50000-',50000,b.length]]){
 const r=await call('stream',{id},{Range:'bytes='+range})
 assert.equal(r.status,206);assert(Buffer.from(await r.arrayBuffer()).equals(b.subarray(start,end)))
}
assert.equal((await call('stream',{id},{Range:'bytes=99999999-'})).status,416)
console.log('PASS ranges')
const r=await call('probe');console.log('origin',r.status,r.ok?await r.json():'unavailable')
