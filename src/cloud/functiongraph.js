import {AsyncLocalStorage} from 'node:async_hooks'
import {createFunctionGraph} from '../shared/functiongraph.js'

// A Worker isolate can serve overlapping fetch and cron events. Keep the
// client local to the event, including its waitUntil jobs, never global fetch.
const current=new AsyncLocalStorage()
const clients=new WeakMap()
export const functionGraph=()=>current.getStore()

export function withFunctionGraph(handler){
 return (event,env,ctx)=>{
  if(env&&!clients.has(env))clients.set(env,createFunctionGraph(env))
  return current.run(clients.get(env),()=>handler(event,env,ctx))
 }
}
