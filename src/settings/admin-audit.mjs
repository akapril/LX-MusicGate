import {readFileSync} from 'node:fs'
import {auditLimit} from '../shared/admin-audit.js'

export function localAudit(dataDir,testing,atomic){
 const file=new URL('admin-audit.json',dataDir)
 let entries=testing?[]:null
 function read(){
  if(entries)return entries
  try{
   const data=JSON.parse(readFileSync(file,'utf8'))
   if(!Array.isArray(data))throw Error('Invalid audit log')
   entries=data.slice(0,auditLimit)
  }catch(error){
   if(error.code!=='ENOENT')throw error
   entries=[]
  }
  return entries
 }
 return {read,append(entry){
  const next=[entry,...read().slice(0,auditLimit-1)]
  if(!testing)atomic(file,next)
  entries=next
 }}
}
