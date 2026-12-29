import {test} from 'node:test'
import assert from 'node:assert/strict'
import {adapter} from '../src/providers/adapter.js'

test('fixed public recording checks the GET itself and supports seeking', async t=>{
 const origin='https://example.invalid/public.ogg'
 const track={size:1943425}
 const play=(range)=>adapter(origin).stream(new Request('http://localhost/',{
  headers:range?{Range:range}:{}
 }),track)
 const responses=[]
 const get=t.mock.method(globalThis,'fetch',async(url,opts)=>{
  assert.equal(url,origin)
  assert.equal(opts.redirect,'manual')
  assert.equal(opts.method,'GET')
  const result=responses.shift()
  if(result instanceof Error)throw result
  return result
 })
 const ogg={'Content-Type':'application/ogg'}
 responses.push(new Response(null,{headers:{...ogg,'Content-Length':String(track.size)}}))
 assert.equal((await play()).status,200)
 assert.equal(get.mock.callCount(),1)
 assert.equal((await play('bytes=-')).status,416)
 assert.equal(get.mock.callCount(),1)
 responses.push(new Error('transient'),new Response(null,{status:206,
  headers:{...ogg,'Content-Length':'4096','Content-Range':'bytes 4096-8191/'+track.size}}))
 const partial=await play('bytes=4096-8191')
 assert.equal(partial.status,206)
 assert.equal(get.mock.callCount(),3)
 assert.equal(get.mock.calls[2].arguments[1].headers.Range,'bytes=4096-8191')
 assert.equal(partial.headers.get('Content-Range'),'bytes 4096-8191/'+track.size)
 for(const span of ['bytes 0-4095/1943425','bytes 4096-8191/2000000','bytes 4096-8190/1943425']){
  responses.push(new Response(null,{status:206,headers:{...ogg,'Content-Length':'4096','Content-Range':span}}))
  assert.equal((await play('bytes=4096-8191')).status,502)
 }
 responses.push(new Response(null,{headers:{...ogg,'Content-Length':'4096'}}))
 assert.equal((await play()).status,502)
 responses.push(new Response(null,{headers:{'Content-Type':'text/html','Content-Length':String(track.size)}}))
 assert.equal((await play()).status,502)
 responses.push(new Response(null,{status:416}))
 assert.equal((await play('bytes=9999999-')).status,416)
})
