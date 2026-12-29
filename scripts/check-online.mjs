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
assert.equal((await data('lxProbe',{t:'bad'})).error.code,40)
const probe=await (await call('lxProbe')).json();console.log(probe);if(!probe.resolved)process.exitCode=1
const id=(await data('search3',{query:'在线公版'})).searchResult3.song[0].id
assert.equal(id,'live')
const res=await call('stream',{id})
console.log('origin stream',res.status,res.headers.get('x-lx-validated'))
assert.equal(res.status,200)
const buf=Buffer.from(await res.arrayBuffer())
assert.equal(buf.length,2601437)
const ff=spawnSync('ffmpeg',['-v','error','-xerror','-i','pipe:0','-progress','pipe:1','-f','null','-'],{input:buf})
assert.equal(ff.status,0);console.log('PASS OGG',buf.length,ff.stdout.toString().match(/out_time=([^\n]+)/g).at(-1))
const r=await call('stream',{id},{Range:'bytes=4096-8191'})
console.log('Range',r.status)
assert.equal(r.status,206);assert(Buffer.from(await r.arrayBuffer()).equals(buf.subarray(4096,8192)))
