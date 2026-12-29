// Same request handler as the Worker. Only Tailscale Serve terminates TLS.
import {poolDay,poolDue} from '../providers/discovery-pool.js'
import http from 'node:http'
import {readFileSync,existsSync,mkdirSync} from 'node:fs'
import {Readable} from 'node:stream'
import {pipeline} from 'node:stream/promises'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import worker,{publicTrack,streamPublic} from './worker.js'
import {createPanel} from '../settings/panel.mjs'
import {createProviderSearch} from '../providers/provider-search.mjs'
import {library} from '../library/local-library.mjs'
import {collection} from '../library/collection.mjs'
import {fileURLToPath} from 'node:url'
process.umask(0o077)

// The server bundle and its worker are siblings in dist/. Persistent files stay at the project root.
let filePass=''
try{filePass=JSON.parse(readFileSync(new URL('../secret.json',import.meta.url),'utf8')).MUSIC_PASS||''}catch{}
const MUSIC_PASS=process.env.MUSIC_PASS||filePass
if(!MUSIC_PASS) throw new Error('Missing MUSIC_PASS (set env MUSIC_PASS or create secret.json)')
const localLibrary=library()
void localLibrary.refresh()
setInterval(()=>localLibrary.refresh(),60000).unref()
const testing=process.argv[2]==='--test'
const dataDir=new URL('../data/',import.meta.url)
mkdirSync(dataDir,{recursive:true,mode:0o700})
const usersDir=new URL('users/',dataDir)
mkdirSync(usersDir,{recursive:true,mode:0o700})
const collections=collection(testing?':memory:':fileURLToPath(new URL('music.db',dataDir)),{recommendations:true,username:'lx'})
const userCollections=new Map([['lx',collections]])
const collectionsFor=user=>{
 if(userCollections.has(user))return userCollections.get(user)
 if(!/^[a-zA-Z0-9_-]{1,32}$/.test(user))return collections
 const db=collection(testing?':memory:':fileURLToPath(new URL(user+'.db',usersDir)),{recommendations:true,username:user})
 userCollections.set(user,db)
 return db
}
const rawProviderSearch=process.env.LX_CATALOG_SEARCH==='0'?null:createProviderSearch()
const transcodeOgg=process.env.LX_OGG_TRANSCODE!=='0'
const panel=createPanel({dataDir,pass:MUSIC_PASS,collectionsFor,testing,localLibrary,publicTrack,streamPublic,collections,fallbackSearch:rawProviderSearch,transcodeOgg})
const users=panel.users
if(!testing){
 const tick=async()=>{
  if(poolDue(panel.poolStatus()))await panel.refreshPool()
  const age=Date.now()-Date.parse(panel.poolStatus().updatedAt)
  setTimeout(tick,age>=0&&age<poolDay?poolDay-age:poolDay).unref()
 }
 void tick()
 const sync=async()=>{
  try{await panel.syncSubscriptions(user=>userCollections.has(user)||existsSync(new URL(user+'.db',usersDir)))}
  catch{console.warn('Playlist sync deferred')}
  finally{setTimeout(sync,60000).unref()}
 }
 setTimeout(sync,15000).unref()
}
const chartRefreshMs=Math.max(5*60*1000,Number(process.env.LX_CHART_REFRESH_MS)||30*60*1000)
if(!testing&&panel.lxStreamEnabled){
 void panel.refreshCharts?.().then(list=>{if(list?.length)console.log(new Date().toISOString(),'CHARTS refreshed:',list.length,'playlists')}).catch(()=>{})
 setInterval(()=>{
  void panel.refreshCharts?.().then(list=>{if(list?.length)console.log(new Date().toISOString(),'CHARTS refreshed:',list.length,'playlists')}).catch(()=>{})
 },chartRefreshMs).unref()
}
const providerSearch=rawProviderSearch?panel.search(rawProviderSearch):null
const port=testing?(process.env.PORT==='0'?0:18728):(Number(process.env.PORT)||18726)
const host=testing?'127.0.0.1':(process.env.LX_HOST||'127.0.0.1')
const server=http.createServer(async(req,res)=>{
 const started=Date.now()
 try {
  const method=req.method
  const rawUrl=(req.url||'/').replace(/^\/{2,}/,'/')
  const settings=['/','/settings','/api/sources'].includes(rawUrl)
  const adapter=/^\/v1\/tracks(?:\/[A-Za-z0-9_-]{1,100}\/stream)?$/.test(rawUrl)
  if(!adapter&&(settings? !['GET','HEAD','POST','OPTIONS'].includes(method):
     !['GET','HEAD','POST'].includes(method)||!/^\/rest\/\w+(?:\.view)?(?:\?|$)/.test(rawUrl))){
   console.log(new Date().toISOString(),method,rawUrl.split('?')[0],404,Date.now()-started+'ms')
   res.writeHead(404).end();return
  }
  const chunks=[]
  let bytes=0
  for await(const chunk of req){
   bytes+=chunk.length
   if(bytes>4*1024*1024){res.writeHead(413).end();return}
   chunks.push(chunk)
  }
  const headers=new Headers()
  for(const k of ['content-type','range','origin','access-control-request-method','access-control-request-headers'])if(req.headers[k])headers.set(k,req.headers[k])
  if(adapter){
   if(!['GET','HEAD'].includes(method)){res.writeHead(405).end();return}
   const auth=req.headersDistinct.authorization
   if(auth?.length===1)headers.set('authorization',auth[0])
  }
  const postBody=method==='POST'?Buffer.concat(chunks):undefined
  // Preserve the browser-facing host and port for the settings origin check.
  const protocol=req.headers['x-forwarded-proto']==='https'?'https:':'http:'
  const origin=settings&&req.headers.host?protocol+'//'+req.headers.host:'http://localhost'
  if(res.destroyed)return
  const client=new AbortController()
  res.once('close',()=>{if(!res.writableFinished)client.abort()})
  const request=new Request(origin+rawUrl,{headers,method,body:postBody,signal:client.signal})
  const hideDemoTracks=!testing&&process.env.LX_HIDE_DEMO_TRACKS!=='0'
  const response=adapter?await panel.adapterRequest(request):settings?await panel.handle(request):await worker.fetch(request,{MUSIC_PASS,users,localLibrary,collections,collectionsFor,providerSearch,panel,hideDemoTracks})
  if(client.signal.aborted){await response.body?.cancel();return}
  const parsed=new URL('http://localhost'+rawUrl)
  const qp=new URLSearchParams(parsed.search)
  if(method==='POST'&&postBody&&headers.get('content-type')?.includes('application/x-www-form-urlencoded')){
   for(const [k,v] of new URLSearchParams(postBody.toString('utf8')))qp.set(k,v)
  }
  const safePath=parsed.pathname
  if(safePath.startsWith('/rest/')&&!safePath.includes('ping')){
   const client=(qp.get('c')||'').replace(/[\x00-\x1f\x7f\s]/g,'').slice(0,24)
   const folder=qp.get('musicFolderId')||''
   const fmt=qp.get('f')||''
   const qlen=(qp.get('query')||qp.get('any')||'').length
   const hasId=qp.has('id')?1:0
   const ct=(response.headers.get('content-type')||'').split(';')[0]
   const src=response.headers.get('x-lx-source')||''
   const rawId=qp.get('id')||''
   const idTag=safePath.includes('getCoverArt')&&rawId?' idp='+(rawId.match(/^(?:[a-z]+-){1,2}/)?.[0]||rawId.slice(0,14)):''
   const typeTag=/getAlbumList/.test(safePath)&&qp.get('type')?' type='+qp.get('type').replace(/[^a-zA-Z0-9_-]/g,'').slice(0,24):''
   const reqUser=(qp.get('u')||'').replace(/[\x00-\x1f\x7f\s]/g,'').slice(0,16)
   console.log(new Date().toISOString(),method,safePath,response.status,Date.now()-started+'ms','u='+reqUser,'c='+client,'f='+fmt,'folder='+folder,'qlen='+qlen,'hasId='+hasId+idTag+typeTag,'ct='+ct,...(src?['src='+src]:[]))
  }
  res.writeHead(response.status,Object.fromEntries(response.headers))
  if(response.body&&method!=='HEAD')await pipeline(Readable.fromWeb(response.body),res)
  else res.end()
 }catch{
  if(!res.headersSent)res.writeHead(502)
  res.end()
 }
})
server.requestTimeout=15000
server.headersTimeout=10000
server.listen(port,host)
await once(server,'listening')
console.log(new Date().toISOString(),'LX-Subsonic listening on http://'+host+':'+server.address().port)
const useTailscale=!testing&&process.env.LX_TAILSCALE_SERVE!=='0'&&existsSync('/usr/local/bin/tailscale')
if(useTailscale){
 const serve=spawn('/usr/local/bin/tailscale',['serve','--https=10443','http://127.0.0.1:'+port],{stdio:['ignore','inherit','inherit']})
 for(const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>serve.kill('SIGINT'))
 await once(serve,'exit')
 server.closeAllConnections()
 server.close()
}else{
 for(const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>{server.closeAllConnections();server.close();process.exit(0)})
}
