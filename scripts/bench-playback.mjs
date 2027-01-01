import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {Readable} from 'node:stream'
import {setTimeout as wait} from 'node:timers/promises'
import {loadWorker} from './load-worker.mjs'
import {createLXStream} from '../src/lx/lx-stream.mjs'
import {collection} from '../src/library/collection.mjs'

// Real handlers and LX runtimes, synthetic bytes only. Never contact a provider.
const rounds=5,chartMs=80,cdnMs=10,dbMs=10,burst=8
const script=`
 lx.on("request",async({source,info})=>{
  if(source==="tx")throw Error("fixture miss")
  return "https://cdn.example.org/"+info.musicInfo.songmid+".mp3"
 })
 const s={actions:["musicUrl"],qualitys:["128k"]}
 lx.send("inited",{status:true,sources:{kw:s,tx:s}})`
const request=(action,id)=>new Request('https://bench.test/rest/'+action+'.view?'+
 new URLSearchParams({u:'lx',p:'bench',f:'json',id}),{headers:action==='stream'?{Range:'bytes=0-2047'}:{}})
const headers={'content-type':'audio/mpeg','content-length':'2048','content-range':'bytes 0-2047/4096'}
const bytes=Buffer.alloc(2048,0x49)
const median=xs=>Number(xs.sort((a,b)=>a-b)[Math.floor(xs.length/2)].toFixed(1))
async function firstBlock(play){
 const start=performance.now()
 const res=await play()
 assert.equal(res?.status,206)
 assert.equal(res.headers.get('content-type'),'audio/mpeg')
 const reader=res.body.getReader()
 try{
  assert.ok((await reader.read()).value?.length)
  return {ms:performance.now()-start,source:res.headers.get('x-lx-source')}
 }finally{await reader.cancel()}
}

async function nodeBench(){
 const {default:worker}=await loadWorker()
 const config={mode:'lx',script,quality:'128k',profile:{sources:{kw:['128k'],tx:['128k']}}}
 const player=createLXStream({enabled:true,getConfig:()=>config,getProfile:()=>config.profile,
  async open(url){
   assert.equal(new URL(url).hostname,'cdn.example.org')
   await wait(cdnMs)
   return Object.assign(Readable.from([bytes]),{statusCode:206,headers})
  }})
 const row=id=>({source:'kw',sourceId:id,title:'Fixture '+id,artist:'Test',duration:180,refs:{rid:id}})
 const cold=[],next=[],replay=[],fallback=[]
 let charts=0,hits=0,switchHits=0,recovered=0
 for(let i=0;i<rounds;i++){
  const db=collection(':memory:')
  try{
   const a=row(String(100+i)),b=row(String(200+i))
   db.importLists([{name:'Pair',tracks:[a,b]}])
   let chartsReady=false
   const panel={binding:()=>false,lxStreamEnabled:true,lxStreamPlay:player.stream,lxStreamWarm:player.warm,lxStreamWarmNext:player.warmNext,
    async lxCharts(){
     charts++
     if(!chartsReady)await wait(chartMs)
     chartsReady=true
     return []
    }}
   const env={MUSIC_PASS:'bench',collections:db,panel}
   const {playlist:[list]}=db.handle('getPlaylists',new URLSearchParams(),[],'GET').playlists
   const res=await worker.fetch(request('getPlaylist',list.id),env)
   const [first,second]=(await res.json())['subsonic-response'].playlist.entry
   const play=id=>firstBlock(()=>worker.fetch(request('stream',id),env))
   cold.push((await play(first.id)).ms)
   // Simulate listening time so a scheduled prefetch can finish.
   await wait(200)
   next.push((await play(second.id)).ms)
   if(player.diagnostics().logs[0].mode==='cache')switchHits++
   replay.push((await play(second.id)).ms)
   if(player.diagnostics().logs[0].mode==='cache')hits++
   const alternate=row(String(300+i))
   const miss={...alternate,source:'tx',refs:{mid:alternate.sourceId},alts:[alternate]}
   const result=await firstBlock(()=>player.stream(request('stream','lx-miss'),miss))
   fallback.push(result.ms)
   if(result.source==='lx-stream-fallback-kw')recovered++
  }finally{db.close()}
 }
 return {rounds,firstMs:median(cold),nextMs:median(next),replayMs:median(replay),fallbackMs:median(fallback),
  switchHits,replayHits:hits,fallbackSuccesses:recovered,chartLoads:charts}
}

async function cloudBench(){
 const {default:worker}=await loadWorker('src/cloud/cloud-music-worker.js')
 const sql=new DatabaseSync(':memory:')
 try{
  sql.exec(readFileSync(new URL('../cloud-schema.sql',import.meta.url),'utf8'))
  sql.prepare("INSERT INTO lx_scripts(id,script,streamMode,updatedAt) VALUES('active',?,'proxy','1')").run(script)
  sql.exec("INSERT INTO user_tracks(username,id,source,sourceId,title,artist,added) VALUES('lx','lx-a','kw','123','A','Test','')")
  let reads=0
  const DB={prepare(query){
   const stmt=sql.prepare(query)
   function bind(...args){
    return {bind,run:async()=>stmt.run(...args),
     async first(){reads++;await wait(dbMs);return stmt.get(...args)},
     async all(){reads++;await wait(dbMs);return {results:stmt.all(...args)}}}
   }
   return bind()
  }}
  async function run(){
   reads=0
   const results=await Promise.all(Array.from({length:burst},()=>firstBlock(()=>
    worker.fetch(request('stream','lx-a'),{DB,MUSIC_PASS:'bench'}))))
   return {reads,medianMs:median(results.map(r=>r.ms)),memoryHits:results.filter(r=>r.source==='lx-mem').length}
  }
  return {burst,cold:await run(),warm:await run()}
 }finally{sql.close()}
}

const originalFetch=globalThis.fetch
try{
 globalThis.fetch=async url=>{
  assert.equal(new URL(url).hostname,'cdn.example.org')
  await wait(cdnMs)
  return new Response(bytes,{status:206,headers})
 }
 console.log('Offline fixture (ms)',{chartMs,cdnMs,dbMs})
 console.log('Node (median)',await nodeBench())
 console.log('Cloud (same track)',await cloudBench())
}finally{globalThis.fetch=originalFetch}
