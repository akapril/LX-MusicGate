import test from 'node:test'
import assert from 'node:assert/strict'
import {loadWorker} from '../scripts/load-worker.mjs'
import {loadPool} from '../src/cloud/discovery.js'

const {default:worker}=await loadWorker('src/cloud/cloud-music-worker.js')
function environment(charts=[]){
 const DB={prepare(sql){
  return {
   bind(){return this},run:async()=>{},first:async()=>null,
   all:async()=>({results:sql.includes('FROM charts')?charts:[]})
  }
 }}
 return {DB,MUSIC_PASS:'admin-pass',USERS_JSON:JSON.stringify({guest:'guest-pass'})}
}

test('overlapping charts keep the first track and count it once in search, albums and scans',async()=>{
 const song=(id,title)=>({id,source:'kw',title,artist:'甲',album:'合辑',duration:100})
 const chart=(id,tracks)=>({id,updated:'2026-10-01T00:00:00Z',tracks:JSON.stringify(tracks)})
 const env=environment([
  chart('chart-kw-hot',[song('lx-b','乙'),song('lx-a','甲')]),
  chart('chart-kw-new',[song('lx-b','另一个标题'),song('lx-c','丙')])
 ])
 const get=async action=>{
  const res=await worker.fetch(new Request('https://example.org/rest/'+action+'?u=lx&p=admin-pass&f=json'),env,{})
  return (await res.json())['subsonic-response']
 }
 const count=(await get('getScanStatus')).scanStatus.count
 assert.equal(count,3)
 const songs=(await get('search3')).searchResult3.song
 assert.deepEqual(songs.map(s=>s.title),['乙','甲','丙'])
 const [album]=(await get('getAlbumList2')).albumList2.album
 assert.equal(album.songCount,count)
 assert.equal(album.duration,300)
})

test('pool TTL and stale snapshots are scoped to each DB, and failed reads retry immediately',async t=>{
 let now=1000
 t.mock.method(Date,'now',()=>now)
 const warnings=[]
 t.mock.method(console,'warn',(...args)=>warnings.push(args.join(' ')))
 function database(id){
  return {id,prepare(){
   return {
    bind(){return this},
    first:async()=>{
     if(this.fail==='meta')throw Error('sensitive D1 error')
     return {profile:JSON.stringify({updatedAt:'stamp-'+this.id})}
    },
    all:async()=>{
     if(this.fail==='rows')throw Error('sensitive D1 error')
     if(this.fail==='unsuccessful')return {success:false,results:[]}
     return {results:[{id:this.id}]}
    }
   }
  }}
 }
 const a=database('a'),b=database('b'),cold=database('cold')
 const first=await loadPool(a),second=await loadPool(b)
 assert.deepEqual(first,{rows:[{id:'a'}],updatedAt:'stamp-a'})
 assert.deepEqual(second.rows,[{id:'b'}])
 a.fail='rows'
 b.fail=cold.fail='meta'
 now+=599999
 assert.deepEqual(await loadPool(a),first)
 assert.equal(warnings.length,0)
 now+=1
 assert.deepEqual(await loadPool(a),first)
 assert.deepEqual(await loadPool(b),second)
 assert.equal(warnings.length,2)
 assert.doesNotMatch(warnings.join(' '),/sensitive/)
 a.fail='unsuccessful'
 assert.deepEqual(await loadPool(a),first)
 assert.deepEqual(await loadPool(cold),{rows:[]})
 a.fail=null
 a.id='recovered'
 assert.deepEqual((await loadPool(a)).rows,[{id:'recovered'}])
})

test('admin probe reports bounded per-platform search health without leaking provider data',async t=>{
 const env=environment()
 const probe=(u,p)=>worker.fetch(new Request('https://example.org/api/sources',{
  method:'POST',body:JSON.stringify({action:'probe',u,p})
 }),env,{})
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000})
 let hanging
 const calls=[]
 t.mock.method(globalThis,'fetch',async(url,{signal})=>{
  const host=new URL(url).hostname
  calls.push(host)
  switch(host){
   case 'search.kuwo.cn':return Response.json({abslist:[{MUSICRID:'MUSIC_1',SONGNAME:'private-title',ARTIST:'甲',DURATION:180}]})
   case 'c.y.qq.com':return Response.json({data:{song:{list:[]}}})
   case 'songsearch.kugou.com':return new Response('private-error',{status:403})
   case 'music.163.com':hanging=signal;return new Promise(()=>{})
   case 'pd.musicapp.migu.cn':return Response.json({message:'private-error'},{status:429})
  }
 })
 assert.equal((await probe('guest','guest-pass')).status,403)
 assert.equal((await probe('lx','wrong')).status,401)
 assert.equal(calls.length,0)
 const pending=probe('lx','admin-pass')
 await new Promise(setImmediate)
 t.mock.timers.tick(2000)
 const response=await pending
 assert.equal(response.status,200)
 const result=await response.json()
 assert.doesNotMatch(JSON.stringify(result),/private-title|private-error|admin-pass|guest-pass/)
 assert.equal(result.ok,true)
 assert.equal(result.searchCounts.kw,1)
 assert.equal(result.wasmInit,'no-script')
 assert.equal(calls.length,5)
 assert.ok(hanging.aborted)
 for(const [source,status] of Object.entries({kw:'ok',tx:'empty',kg:'restricted',wy:'timeout',mg:'restricted'})){
  const row=result.searchHealth[source]
  assert.equal(row.status,status,source)
  assert.ok(Number.isFinite(row.ms)&&row.ms>=0&&row.ms<=2000)
 }
 assert.ok(result.searchHealth.wy.ms>result.searchHealth.kw.ms)
})
