import test from 'node:test'
import assert from 'node:assert/strict'
import {accessReader} from '../src/server/access-links.mjs'

const interfaces=()=>({en0:[{address:'192.168.1.4'},{address:'192.168.1.4'},{address:'1.2.3.4'},{address:'::1'}],docker0:[{address:'172.17.0.1'}],tailscale0:[{address:'100.99.1.1'}]})
const host='music.sample.ts.net'
const mapping=(port,target='http://127.0.0.1:18726')=>({
 TCP:{[port]:{HTTPS:true}},Web:{[host+':'+port]:{Handlers:{'/':{Proxy:target}}}}
})
const status={BackendState:'Running',Self:{Online:true,DNSName:host+'.'},Peer:{private:'secret'}}
const serve={...mapping(10000),AllowFunnel:{[host+':10000']:true},Foreground:{a:mapping(10443),b:mapping(443,'http://127.0.0.1:8123')}}
const read=(opts={})=>accessReader({env:{},port:18726,host:'127.0.0.1',interfaces,query:async cmd=>cmd==='status'?status:serve,...opts})
test('only matching HTTPS root proxies are shown, including foreground Serve and public Funnel',async()=>{
 const info=await read()()
 assert.equal(info.tailscale,'online')
 assert.deepEqual(info.links,[
  {kind:'funnel',url:'https://music.sample.ts.net:10000',manual:false},
  {kind:'serve',url:'https://music.sample.ts.net:10443',manual:false}])
 assert.ok(!JSON.stringify(info).includes('secret'))
})
test('loopback does not advertise LAN, wildcard lists private listeners, not virtual adapters or public IPs',async()=>{
 const query=async()=>{throw Error('no daemon')}
 assert.deepEqual((await read({query})()).links,[])
 const info=await read({host:'0.0.0.0',port:8888,query})()
 assert.equal(info.tailscale,'unavailable')
 assert.deepEqual(info.links,[{kind:'lan',url:'http://192.168.1.4:8888',manual:false}])
 assert.deepEqual((await read({host:'192.168.1.4'})()).links.map(i=>i.kind),['lan'])
})
test('NAS accepts only clean origins, never executes CLI or advertises container addresses',async()=>{
 let calls=0
 const env={LX_CONTAINER:'1',LX_LAN_URL:'http://nas.local:9988/',LX_FUNNEL_URL:'https://u:p@node.example',LX_TAILSCALE_URL:'http://bad.example'}
 const info=await read({host:'0.0.0.0',env,query:async()=>{calls++}})()
 assert.equal(calls,0)
 assert.equal(info.tailscale,'container')
 assert.deepEqual(info.links,[{kind:'lan',url:'http://nas.local:9988',manual:true}])
 for(const bad of ['https://site.test/settings','https://site.test/?p=secret','https://site.test/#secret','file:///secret','javascript:alert(1)']){
  const opts={LX_CONTAINER:'1',LX_LAN_URL:bad}
  assert.deepEqual((await read({env:opts})()).links,[])
 }
})
test('disconnected state hides stale rules and concurrent reads share one status check',async()=>{
 let calls=0
 const check=read({query:async cmd=>{calls++;return cmd==='status'?{...status,BackendState:'Stopped'}:serve}})
 const [a,b]=await Promise.all([check(),check()])
 assert.equal(a.tailscale,'offline')
 assert.deepEqual(a.links,[])
 assert.deepEqual(a,b)
 assert.ok(calls<=2)
})

test('foreground Serve failure leaves HTTP available and shutdown only stops a live child',async()=>{
 const {EventEmitter}=await import('node:events')
 const {startServe}=await import('../src/server/foreground-serve.mjs')
 for(const event of ['error','exit','shutdown']){
  const child=new EventEmitter(),signals=[],warnings=[]
  child.kill=signal=>signals.push(signal)
  const stop=startServe(18888,(_command,args)=>{
   assert.deepEqual(args,['serve','--https=10443','http://127.0.0.1:18888'])
   return child
  },msg=>warnings.push(msg))
  if(event!=='shutdown')child.emit(event,1)
  stop()
  child.emit('exit',0)
  assert.deepEqual(signals,event==='shutdown'?['SIGINT']:[])
  assert.equal(warnings.length,event==='shutdown'?0:1)
 }
})
