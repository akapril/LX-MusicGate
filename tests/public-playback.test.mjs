import test from 'node:test'
import {strict as assert} from 'node:assert'
import {createHash} from 'node:crypto'
import {cachedRecording,relayRecording} from '../src/providers/public-playback.js'
const raw=Buffer.from('OggS:0123456789')
const file={size:raw.length,sha1:createHash('sha1').update(raw).digest('hex')}
const req=new Request('http://localhost/')
function first(){
 return new Response(new ReadableStream({start(c){c.enqueue(raw.subarray(0,6))}}),{headers:{'Content-Length':String(file.size)}})
}
test('a stalled stream resumes exactly at the first missing byte and caches only the verified result',async()=>{
 let saved=null
 const r=relayRecording(req,first(),file,async retry=>{
  assert.equal(retry.headers.get('range'),'bytes=6-14')
  return new Response(raw.subarray(6),{status:206,headers:{'Content-Range':'bytes 6-14/15','Content-Length':'9'}})
 },data=>{saved=data},{timeout:20})
 assert.equal(r.headers.get('x-lx-cache'),'miss')
 assert.equal(await r.text(),raw.toString())
 assert.deepEqual(Buffer.from(saved),raw)
 const seek=range=>cachedRecording(new Request(req,{headers:{range}}),saved)
 assert.equal(await seek('bytes=2-4').text(),'gS:')
 assert.equal(await seek('bytes=-4').text(),'6789')
 assert.equal(seek('bytes=16-').status,416)
 assert.equal(seek('bytes=-').status,416)
 assert.equal(cachedRecording(new Request(req,{method:'HEAD'}),saved).body,null)
})
test('reject mismatched resumes and incorrect checksums',async()=>{
 const accept=()=>assert.fail()
 const wrong=relayRecording(req,first(),file,async()=>new Response(raw),accept,{timeout:20})
 await assert.rejects(wrong.arrayBuffer())
 const corrupt=relayRecording(req,new Response(Buffer.alloc(file.size),{headers:{'content-length':file.size}}),file,null,accept)
 await assert.rejects(corrupt.arrayBuffer())
})
