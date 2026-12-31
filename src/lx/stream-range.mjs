import {isHtmlLike} from './stream-http.mjs'

// Only a single contiguous interval can be streamed as an audio response.
const strongTag=value=>typeof value==='string'&&/^"[!#-~\x80-\xff]*"$/.test(value)&&value.length<=4096
const httpDate=value=>Number.isFinite(Date.parse(value))&&new Date(value).toUTCString()===value

export function requestedRange(headers){
 const value=headers.get('range')
 if(value==null)return null
 const match=/^bytes=(\d*)-(\d*)$/i.exec(value.trim())
 if(!match||!match[1]&&!match[2])return false
 const start=match[1]?Number(match[1]):null,end=match[2]?Number(match[2]):null
 if(start!=null&&!Number.isSafeInteger(start)||end!=null&&!Number.isSafeInteger(end)||
    (start==null?end===0:end!=null&&start>end))return false
 const validator=headers.get('if-range')
 // Invalid or weak validators cannot authorize a partial response.
 if(validator!=null&&!strongTag(validator)&&!httpDate(validator))return null
 return {start,end,validator,value:'bytes='+match[1]+'-'+match[2]}
}

export function audioInterval({headers,statusCode},range){
 if(headers['content-encoding']&&!/^identity$/i.test(headers['content-encoding']))return
 const raw=headers['content-length']
 const length=raw==null?null:Number(raw)
 if(raw!=null&&(!/^\d+$/.test(raw)||!Number.isSafeInteger(length)))return
 if(statusCode===200)return {start:0,end:length==null?null:length-1,length,total:length}
 const match=/^bytes (\d+)-(\d+)\/(\d+|\*)$/i.exec(headers['content-range'])
 if(statusCode!==206||!range||!match)return
 const start=Number(match[1]),end=Number(match[2]),total=match[3]==='*'?null:Number(match[3])
 if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end+1)||start>end||
    total!=null&&(!Number.isSafeInteger(total)||total<=end)||length!=null&&length!==end-start+1)return
 if(range.start==null){
  if(total==null||start!==Math.max(0,total-range.end)||end!==total-1)return
 }else{
  if(start!==range.start)return
  if(total!=null&&end!==Math.min(range.end??total-1,total-1)||range.end!=null&&end>range.end)return
 }
 if(range.validator){
  const current=headers[strongTag(range.validator)?'etag':'last-modified']
  if(current!=null&&current!==range.validator)return
 }
 return {start,end,length:end-start+1,total}
}

// Retry only a known byte interval with a strong validator. Never combine bytes
// from a different URL, a different entity, or a restarted full download.
export function audioBody(req,{res,iter,firstBuf,interval,finalUrl},openAudio){
 const {length,start,end,total}=interval
 const etag=res.headers.etag
 const stop=new AbortController()
 let sent=firstBuf.length,retried=false
 async function reconnect(error){
  if(retried||total==null||!strongTag(etag)||stop.signal.aborted||req.signal.aborted)throw error
  retried=true
  res.destroy()
  const signal=AbortSignal.any([req.signal,stop.signal])
  const headers={Accept:'audio/*, application/ogg, application/octet-stream',Range:'bytes='+(start+sent)+'-'+end,'If-Range':etag}
  const next=await openAudio({method:'GET',signal},finalUrl,headers,8000,0)
  res=next.res
  iter=next.iter
  const part=audioInterval(res,{start:start+sent,end})
  if(signal.aborted||part?.start!==start+sent||part.end!==end||part.total!==total||
     res.headers.etag!==etag||!next.first?.value?.length||isHtmlLike(next.first.value))throw error
  return next.first
 }
 return new ReadableStream({
  start(controller){controller.enqueue(firstBuf)},
  async pull(controller){
   try{
    if(sent===length){res.destroy();controller.close();return}
    let next
    try{
     next=await iter.next()
     if(next.done&&length!=null)throw Error('Truncated audio response')
    }catch(err){next=await reconnect(err)}
    if(next.done){controller.close();return}
    const chunk=Buffer.isBuffer(next.value)?next.value:Buffer.from(next.value)
    sent+=chunk.length
    if(length!=null&&sent>length)throw Error('Excess audio data')
    controller.enqueue(chunk)
   }catch(err){res.destroy();controller.error(err)}
  },
  cancel(){stop.abort();res.destroy()}
 })
}
