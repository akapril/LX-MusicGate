import {Buffer} from 'node:buffer'

// Base64 plus the invocation envelope must fit FunctionGraph's synchronous limit.
export const maxBytes=4*1024*1024
export const maxMessage=6*1024*1024-8192
export const inputHeaders=['content-type','range','origin']
export const outputHeaders=['content-type','content-range','accept-ranges','location','x-lx-source','x-lx-reason','content-disposition']
export function allow(url,method){
 const p=url.pathname
 if(p==='/'||p==='/settings')return method==='GET'||method==='HEAD'
 if(p==='/api/sources')return method==='POST'
 return /^\/rest\/\w+(?:\.view)?$/.test(p)&&['GET','HEAD','POST'].includes(method)
}
export function selectHeaders(headers,keys){
 return Object.fromEntries(keys.filter(k=>headers.has(k)).map(k=>[k,headers.get(k)]))
}
export async function readLimited(message,limit=maxBytes){
 if(Number(message.headers.get('content-length'))>limit)throw new RangeError()
 const chunks=[]
 let n=0
 if(message.body)for await(const chunk of message.body){
  n+=chunk.byteLength
  if(n>limit)throw new RangeError()
  chunks.push(chunk)
 }
 return Buffer.concat(chunks,n)
}
