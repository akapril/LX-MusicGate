import {Readable} from 'node:stream'
import {followPublic,isRedirect,maxRedirects} from '../lx/stream-http.mjs'

// The bundled service runs on Node, where an unrestricted fetch could reach
// private addresses. Reuse the server's pinned socket for each redirect hop.
export async function publicFetch(input,init={}){
 const request=new Request(input,init)
 const {url,method,headers,redirect,signal}=request
 signal.throwIfAborted()
 headers.set('accept-encoding','identity')
 const body=request.body?Buffer.from(await request.arrayBuffer()):undefined
 const {res,finalUrl}=await followPublic(url,{method,headers,body,signal},redirect==='follow'?maxRedirects:0)
 try{
  const status=res.statusCode
  if(isRedirect(status)&&res.headers.location&&redirect!=='manual')throw Error('REDIRECT_REJECTED')
  const empty=method==='HEAD'||[204,205,304].includes(status)
  if(empty)res.destroy()
  const response=new Response(empty?null:Readable.toWeb(res),{status,headers:res.headers})
  Object.defineProperties(response,{url:{value:finalUrl},redirected:{value:finalUrl!==url}})
  return response
 }catch(error){
  res.destroy()
  throw error
 }
}

// esbuild inject replaces these bindings without modifying the host global.
export {publicFetch as fetch,publicFetch as 'globalThis.fetch'}
