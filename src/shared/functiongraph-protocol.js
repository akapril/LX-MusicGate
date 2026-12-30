import {createHmac} from 'node:crypto'
import {keyword} from '../providers/provider-search.mjs'
import {chartNames} from '../settings/display-settings.js'
import {platforms} from './lx-platforms.js'

export const validKey=key=>typeof key==='string'&&/^[0-9a-f]{64}$/i.test(key)
export const signature=(key,time,body)=>createHmac('sha256',key).update(time+'\n'+body).digest('hex')
export const maxReply=768*1024

// Both ends accept a fixed set of small messages. There is no caller-supplied
// URL, HTTP header, script, account identity or playlist ID in the protocol.
export function validOperation(input){
 if(input?.v!==1)return false
 const {op,source,id,q,duration,quality}=input
 const fields=Object.keys(input).length
 if(op==='ping')return fields===2
 if(op==='chart')return fields===3&&typeof id==='string'&&Object.hasOwn(chartNames,id)
 if(typeof source!=='string'||!Object.hasOwn(platforms,source))return false
 if(op==='search')return fields===4&&typeof q==='string'&&q.length>0&&keyword(q)===q
 if(typeof id!=='string'||!Number.isInteger(duration)||duration<0||duration>604800)return false
 if(op==='resolve')return fields===6&&source==='kw'&&/^\d{1,24}$/.test(id)&&['auto','128k','320k','flac','flac24bit'].includes(quality)
 if(op!=='lyrics'||fields!==5)return false
 if(source==='kg')return /^[a-f0-9]{32}$/i.test(id)
 if(source==='tx')return /^[a-z0-9]{1,64}$/i.test(id)
 return (source==='wy'||source==='kw')&&/^\d{1,24}$/.test(id)
}

export function playbackAddress(data,quality){
 if(!['320k','128k','flac'].includes(data?.quality)||
  (quality!=='auto'&&data.quality!==(quality==='flac24bit'?'flac':quality)))return null
 const raw=data.url
 if(typeof raw!=='string'||raw.length>4096||!/^https?:\/\/(?:[a-z0-9-]+\.)+kuwo\.cn\//i.test(raw)||/[\s\\\x00-\x1f\x7f]/.test(raw))return null
 const url=new URL(raw)
 if(/\.(?:ogg|oga)$/i.test(url.pathname))return null
 const signed=/^\/[0-9a-f]{32}\/([0-9a-f]{8})\//i.exec(url.pathname)
 if(signed&&parseInt(signed[1],16)<Date.now()/1000-6600)return null
 return {url:raw,quality:data.quality}
}
