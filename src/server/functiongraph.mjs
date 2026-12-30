import {lstatSync,readFileSync} from 'node:fs'
import {createFunctionGraph} from '../shared/functiongraph.js'

export function nodeFunctionGraph(env,file){
 if(!file||Object.keys(env).some(k=>k.startsWith('LX_FG_')))return createFunctionGraph(env)
 try{
  const stat=lstatSync(file)
  if(!stat.isFile()||stat.mode&0o077)return null
  return createFunctionGraph(JSON.parse(readFileSync(file,'utf8')))
 }catch{return null}
}
