// Huawei Cloud InvokeFunction, for installations without an API Gateway.
// A fixed POST path with no query string: never sign an operator-supplied host.
import {createHash,createHmac} from 'node:crypto'
const digest=text=>createHash('sha256').update(text).digest('hex')

export function createInvocation({LX_FG_URN:urn,LX_FG_AK:ak,LX_FG_SK:sk,LX_FG_URL:url}){
 if(url||typeof urn!=='string'||typeof ak!=='string'||typeof sk!=='string'||
    !/^[a-z0-9]{16,64}$/i.test(ak)||!/^[!-~]{32,128}$/.test(sk))return null
 const match=/^urn:fss:([a-z]{2}-[a-z0-9-]{1,32}):([a-z0-9]{32}):function:[a-zA-Z0-9_-]{1,128}:[a-zA-Z0-9_-]{1,128}(?::[a-zA-Z0-9_.-]{1,128})?$/.exec(urn)
 if(!match)return null
 const [,region,project]=match
 const host='functiongraph.'+region+'.myhuaweicloud.com'
 const path='/v2/'+project+'/fgs/functions/'+urn+'/invocations'
 // The signature uses percent-encoded path segments and a trailing slash.
 // The actual request path follows the SDK and retains the literal URN.
 const canonical=path.replaceAll(':','%3A')+'/'
 function sign(body,time){
  const date=new Date(Number(time)).toISOString().replace(/[-:]|\.\d{3}/g,'')
  const headers={'content-type':'application/json',host,'x-cff-request-version':'v1','x-sdk-date':date}
  const names=Object.keys(headers).sort()
  const lines=names.map(k=>k+':'+headers[k]+'\n').join('')
  const signed=names.join(';')
  const request=['POST',canonical,'',lines,signed,digest(body)].join('\n')
  const input=['SDK-HMAC-SHA256',date,digest(request)].join('\n')
  const mac=createHmac('sha256',sk).update(input).digest('hex')
  delete headers.host // fetch supplies the host from the fixed URL.
  headers.authorization='SDK-HMAC-SHA256 Access='+ak+', SignedHeaders='+signed+', Signature='+mac
  return headers
 }
 return {url:'https://'+host+path,sign}
}

export function invocationBody(reply){
 // Some API versions wrap the function's return value in a result string.
 if(reply?.result!=null){
  if(reply.status!==200&&reply.status!=='200')return null
  reply=typeof reply.result==='string'?JSON.parse(reply.result):reply.result
 }
 if(reply?.statusCode!==200||reply.isBase64Encoded!==false||typeof reply.body!=='string')return null
 return JSON.parse(reply.body)
}
