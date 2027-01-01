// Same request handler as the Worker. Only Tailscale Serve terminates TLS.
import http from 'node:http'
import {createHash} from 'node:crypto'
import {subscriptionPacing} from './subscription-pacing.mjs'
import {startMonitor} from './performance.mjs'
import {accessReader} from './access-links.mjs'
import {readFileSync,existsSync,mkdirSync} from 'node:fs'
import {Readable} from 'node:stream'
import {pipeline} from 'node:stream/promises'
import {gzip} from 'node:zlib'
import {promisify} from 'node:util'
import {startServe} from './foreground-serve.mjs'
import {once} from 'node:events'
import worker,{publicTrack,streamPublic} from './worker.js'
import {createPanel} from '../settings/panel.mjs'
import {createProviderSearch} from '../providers/provider-search.mjs'
import {nodeFunctionGraph} from './functiongraph.mjs'
import {library} from '../library/local-library.mjs'
import {collection} from '../library/collection.mjs'
import {sharedFallbackPool} from '../library/shared-fallbacks.mjs'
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
const userCollections=new Map()
const libraryPath=user=>fileURLToPath(user==='lx'?new URL('music.db',dataDir):new URL(user+'.db',usersDir))
// Consult live account permissions on every lookup. No separate index of
// owners or copied fallback records survives a permission change.
const peers=sharedFallbackPool({
 accounts:()=>Object.keys(users),
 allowed:user=>!!users[user]&&panel.permissions(user).import,
 opened:user=>userCollections.get(user),
 file:testing?null:libraryPath
})
const collectionsFor=user=>{
 if(userCollections.has(user))return userCollections.get(user)
 if(!/^[a-zA-Z0-9_-]{1,32}$/.test(user))return null
 const db=collection(testing?':memory:':libraryPath(user),{
  recommendations:true,username:user,sharedFallbacks:peers.forUser(user)
 })
 userCollections.set(user,db)
 return db
}
const collections=collectionsFor('lx')
const helper=nodeFunctionGraph(process.env,testing?null:new URL('../.release/setup/node.fg.json',import.meta.url))
const rawProviderSearch=process.env.LX_CATALOG_SEARCH==='0'?null:createProviderSearch({helper,onLimit:(source,until)=>panel.limitFallback(source,until)})
const transcodeOgg=process.env.LX_OGG_TRANSCODE!=='0'
const port=testing?(process.env.PORT==='0'?0:18728):(Number(process.env.PORT)||18726)
const host=testing?'127.0.0.1':(process.env.LX_HOST||'127.0.0.1')
const accessInfo=accessReader({host,port})
const panel=createPanel({monitorFactory:startMonitor,accessInfo:testing?undefined:accessInfo,dataDir,pass:MUSIC_PASS,collectionsFor,testing,localLibrary,publicTrack,streamPublic,collections,fallbackSearch:rawProviderSearch,transcodeOgg,helper})
const users=panel.users
const pacing=subscriptionPacing()
if(!testing){
 const tick=async()=>{
  try{await panel.runMaintenance()}
  catch{console.warn('Catalog maintenance deferred')}
  finally{setTimeout(tick,60000).unref()}
 }
 void tick()
 let lastScriptCheck=0
 const sync=async()=>{
  let delay=60000
  const skipScriptCheck=Date.now()-lastScriptCheck<60000
  if(!skipScriptCheck)lastScriptCheck=Date.now()
  try{if(await panel.runScheduledSync(user=>userCollections.has(user)||existsSync(new URL(user+'.db',usersDir)),{skipScriptCheck,pacing}))delay=10000}
  catch{console.warn('Playlist sync deferred')}
  finally{setTimeout(sync,delay).unref()}
 }
 setTimeout(sync,15000).unref()
 const fill=async()=>{
  try{await panel.runFallback(pacing.busy)}
  catch{console.warn('Fallback search deferred')}
  finally{setTimeout(fill,10000).unref()}
 }
 setTimeout(fill,30000).unref()
}
const gzipAsync=promisify(gzip)
const compressibleType=/^(?:application\/(?:json|xml|javascript)|text\/)/i
const metadataPath=/^\/rest\/(?:getAlbumList2?|getArtists|getIndexes|getPlaylists|search3)(?:\.view)?$/
function varyEncoding(headers){
 const vary=headers.vary
 if(!vary)headers.vary='Accept-Encoding'
 else if(!vary.toLowerCase().includes('accept-encoding'))headers.vary+=', Accept-Encoding'
}
function validateMetadata(raw,headers,condition){
 // Subsonic sends even authentication failures with HTTP 200.
 if(!/("status":"ok"| status="ok")/.test(raw.toString('utf8',0,160)))return false
 const tag='"'+createHash('sha256').update(raw).digest('hex')+'"'
 headers.etag='W/'+tag
 headers['cache-control']='private, no-cache'
 varyEncoding(headers)
 return condition?.split(',').some(value=>value.trim()==='*'||value.trim().replace(/^W\//,'')===tag)
}
function acceptsGzip(header){
 return typeof header==='string'&&header.split(',').some(part=>{
  const [name,...params]=part.trim().toLowerCase().split(';')
  if(name!=='gzip')return false
  const q=params.map(p=>p.trim()).find(p=>p.startsWith('q='))
  return !q||Number(q.slice(2))>0
 })
}
const providerSearch=rawProviderSearch?panel.search(rawProviderSearch):null
const server=http.createServer(async(req,res)=>{
 const started=Date.now()
 let finishForeground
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
  for(const k of ['content-type','range','if-range','user-agent','origin','access-control-request-method','access-control-request-headers'])if(req.headers[k])headers.set(k,req.headers[k])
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
  if(method!=='HEAD'&&(adapter||rawUrl.startsWith('/rest/'))){
   finishForeground=pacing.start()
   res.once('close',finishForeground)
  }
  const response=adapter?await panel.adapterRequest(request):settings?await panel.handle(request):await worker.fetch(request,{MUSIC_PASS,users,localLibrary,collections,collectionsFor,providerSearch,panel,hideDemoTracks})
  if(client.signal.aborted){await response.body?.cancel();return}
  const parsed=new URL('http://localhost'+rawUrl)
  const qp=new URLSearchParams(parsed.search)
  if(method==='POST'&&postBody&&headers.get('content-type')?.includes('application/x-www-form-urlencoded')){
   for(const [k,v] of new URLSearchParams(postBody.toString('utf8')))qp.set(k,v)
  }
  const safePath=parsed.pathname
  const outHeaders=Object.fromEntries(response.headers)
  const ct=outHeaders['content-type']||''
  if(/^\/rest\/getCoverArt(?:\.view)?$/.test(safePath)&&response.status===200&&ct.startsWith('image/')){
   outHeaders['cache-control']='private, max-age=3600'
  }
  const compressible=response.status===200&&response.body&&!outHeaders['content-encoding']&&
   !outHeaders['content-range']&&compressibleType.test(ct)
  const metadata=compressible&&(method==='GET'||method==='HEAD')&&metadataPath.test(safePath)&&
   /^(?:application\/(?:json|xml)|text\/xml)(?:;|$)/i.test(ct)
  const canGzip=compressible&&method!=='HEAD'&&acceptsGzip(req.headers['accept-encoding'])
  const raw=metadata||canGzip?Buffer.from(await response.arrayBuffer()):null
  const unchanged=metadata&&validateMetadata(raw,outHeaders,req.headers['if-none-match'])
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
   console.log(new Date().toISOString(),method,safePath,unchanged?304:response.status,Date.now()-started+'ms','u='+reqUser,'c='+client,'f='+fmt,'folder='+folder,'qlen='+qlen,'hasId='+hasId+idTag+typeTag,'ct='+ct,...(src?['src='+src]:[]))
  }
  if(unchanged){
   delete outHeaders['content-length']
   res.writeHead(304,outHeaders).end();return
  }
  if(raw){
   if(canGzip&&raw.length>=1024){
    const packed=await gzipAsync(raw,{level:1})
    if(packed.length<raw.length){
     outHeaders['content-encoding']='gzip'
     outHeaders['content-length']=String(packed.length)
     varyEncoding(outHeaders)
     res.writeHead(response.status,outHeaders).end(packed);return
    }
   }
   outHeaders['content-length']=String(raw.length)
   res.writeHead(response.status,outHeaders).end(method==='HEAD'?undefined:raw);return
  }
  res.writeHead(response.status,outHeaders)
  finishForeground?.() // The remainder of an audio stream need not block sync.
  if(response.body&&method!=='HEAD')await pipeline(Readable.fromWeb(response.body),res)
  else res.end()
 }catch{
  if(!res.headersSent)res.writeHead(502)
  res.end()
 }finally{finishForeground?.()}
})
server.requestTimeout=15000
server.headersTimeout=10000
server.once('close',()=>{peers.close();panel.stopMonitor?.()})
server.listen(port,host)
await once(server,'listening')
console.log(new Date().toISOString(),'LX-Subsonic listening on http://'+host+':'+server.address().port)
const useTailscale=!testing&&process.env.LX_TAILSCALE_SERVE!=='0'&&existsSync('/usr/local/bin/tailscale')
const stopServe=useTailscale?startServe(server.address().port):null
for(const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>{
 stopServe?.()
 server.closeAllConnections()
 server.close()
 process.exit(0)
})
