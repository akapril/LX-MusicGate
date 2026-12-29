import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash, createHmac} from 'node:crypto'
import {Buffer} from 'node:buffer'
import worker from '../src/cloud/cloud-entry.js'

const panel='https://lx-settings.example.org'
const credential='lx:检查用例:4'
const basic=s=>'Basic '+Buffer.from(s).toString('base64')
const env={
  AUTH_HASH:createHash('sha256').update(credential).digest('hex'),
  PANEL_KEY:'be'.repeat(32),
  PRIVATE_ORIGIN:'https://demo.example.ts.net:10443'
}
function send(path='/',headers={},method='GET',bindings=env){
  const request=new Request(panel+path,{method,headers:{Authorization:basic(credential),...headers}})
  return worker.fetch(request,bindings)
}

test('only GET and HEAD on the panel accept credentials, never a third-party origin',async()=>{
  for(const path of ['/settings/','/api/sources','/anything','/rest/ping','/example.js']){
    assert.equal((await send(path)).status,404)
  }
  for(const method of ['POST','OPTIONS','PUT','DELETE']){
    const r=await send('/',{},method)
    assert.equal(r.status,405)
    assert.equal(r.headers.get('Allow'),'GET, HEAD')
  }
  for(const headers of [{Origin:'null'},{Origin:'https://other.example.org'},
    {'Sec-Fetch-Site':'same-site'},{'Sec-Fetch-Site':'cross-site'}]){
    const r=await send('/',headers)
    assert.equal(r.status,403)
    assert.equal(r.headers.has('Access-Control-Allow-Origin'),false)
    assert.equal(r.headers.has('WWW-Authenticate'),false)
  }
})

test('a chat link can open a top-level document, but cannot embed it or fetch it',async()=>{
  const navigation={'Sec-Fetch-Site':'cross-site','Sec-Fetch-Mode':'navigate','Sec-Fetch-Dest':'document'}
  assert.equal((await send('/settings',navigation)).status,200)
  for(const extra of [{'Sec-Fetch-Dest':'iframe'},{'Sec-Fetch-Mode':'cors'},{Origin:'https://external.example.org'},{Origin:'null'}]){
    assert.equal((await send('/settings',{...navigation,...extra})).status,403)
  }
})

test('a public HTTP origin is never asked for credentials',async()=>{
  for(const headers of [{},{Authorization:basic(credential)}]){
    const request=new Request('http://lx-settings.example.org/settings',{headers})
    const response=await worker.fetch(request,env)
    assert.equal(response.status,403)
    assert.equal(response.headers.get('www-authenticate'),null)
    assert.doesNotMatch(await response.text(),/\.ts\.net|panel[12]\./)
  }
})

test('Basic auth rejects absent, malformed and wrong credentials before rendering',async()=>{
  const unauthenticated=new Request(panel)
  assert.equal((await worker.fetch(unauthenticated,env)).status,401)
  for(const value of ['','Basic !','Bearer something',basic('lx:'),basic('lx:wrong'),basic('other:wrong'),basic(credential)+'!']){
    const r=await send('/settings',{Authorization:value})
    assert.equal(r.status,401)
    assert.match(r.headers.get('WWW-Authenticate'),/^Basic /i)
    assert.match(r.headers.get('Cache-Control'),/no-store/)
    assert.doesNotMatch(await r.text(),/SETTINGS|\.ts\.net|panel[12]\./)
  }
  const other={...env,AUTH_HASH:createHash('sha256').update('admin:no').digest('hex')}
  assert.equal((await send('/',{Authorization:basic('admin:no')},'GET',other)).status,401)
})

test('misconfigured environment is rejected without returning injected content',async()=>{
  for(const v of ['http://demo.example.ts.net:10443','https://demo.example.ts.net',
    'https://demo.example.ts.net:10443/','https://demo.example.ts.net:10443/path',
    'https://demo.example.ts.net:10443?x=1','https://demo.example.ts.net:10443#x',
    'https://user@demo.example.ts.net:10443','https://demo.example.ts.net.invalid:10443',
    'https://-demo.example.ts.net:10443','https://demo..ts.net:10443','https://bad.ts.net:10443',
    'https://demo.example.ts.net:10443\n','https://demo.example.ts.net:10443;"<script>',
    '',null]){
    const r=await send('/',{},'GET',{...env,PRIVATE_ORIGIN:v})
    assert.equal(r.status,503,v)
    assert.doesNotMatch(await r.text(),/\.ts\.net|panel[12]\.|script/)
  }
  for(const bad of [{AUTH_HASH:env.AUTH_HASH.toUpperCase()},{AUTH_HASH:'a'.repeat(63)},
    {PANEL_KEY:'x'.repeat(64)},{PANEL_KEY:''}]){
    assert.equal((await send('/',{},'GET',{...env,...bad})).status,503)
  }
})

test('a nonce-bound setup script gives the page an expiring signed token, not the password',async()=>{
  const seen=new Set()
  for(const path of ['/','/settings']){
    const start=Date.now()
    const r=await send(path,{Origin:panel,'Sec-Fetch-Site':'same-origin'})
    assert.equal(r.status,200)
    assert.match(r.headers.get('Content-Type'),/^text\/html/)
    assert.match(r.headers.get('Cache-Control'),/no-store/)
    const text=await r.text()
    for(const secret of [credential.split(':')[1],env.AUTH_HASH,env.PANEL_KEY,basic(credential)])assert(!text.includes(secret))
    const init=text.match(/<head>\s*<script nonce="([^"]+)">([^<]+)<\/script>/)
    assert(init)
    const [,nonce,code]=init
    assert(!seen.has(nonce))
    seen.add(nonce)
    const csp=r.headers.get('Content-Security-Policy')
    for(const type of ['script-src','style-src'])assert(csp.includes(type+" 'nonce-"+nonce+"'"))
    assert(csp.includes('connect-src '+env.PRIVATE_ORIGIN+';'))
    assert(csp.includes("frame-ancestors 'none'"))
    assert(!/unsafe-inline|unsafe-eval/.test(csp))
    for(const node of text.matchAll(/<(script|style)\b[^>]*>/gi)){
      assert(node[0].includes('nonce="'+nonce+'"'))
    }
    assert(code.includes('window.SETTINGS_BASE='+JSON.stringify(env.PRIVATE_ORIGIN)))
    const pair=JSON.parse(code.match(/window\.SETTINGS_AUTH=(\{[^}]+\})/)[1])
    assert.equal(pair.u,'lx')
    const [version,ts,signature,...rest]=pair.p.split('.')
    assert.equal(version,'panel2')
    assert(+ts>=start&&+ts<=Date.now())
    assert.equal(signature,createHmac('sha256',env.PANEL_KEY).update('panel2.'+ts+'.lx').digest('hex'))
    assert.deepEqual(rest,[])
  }
  const head=await send('/settings',{'Sec-Fetch-Site':'none'},'HEAD')
  assert.equal(head.status,200)
  assert.equal(head.body,null)
  assert.equal((await send('/',{Authorization:'Basic bad'},'HEAD')).body,null)
})
