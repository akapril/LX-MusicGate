import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
const js=readFileSync(process.argv[2],'utf8')
assert.equal(createHash('sha256').update(js).digest('hex'),'6a967cc7cdccf99c3b9f398a9926ac8fe0a484664c2cbca45918a550a3aa56cc')
const script=`
export default {async fetch(){
let init,handler;
globalThis.lx={EVENT_NAMES:{request:'request',inited:'inited'},send(k,v){init=v},on(k,f){handler=f},request(u,o,cb){
const url='https://test.invalid/audio'
if(u===url)cb(null,{statusCode:200,headers:{'content-type':'audio/mpeg','content-length':'1292584'}})
else cb(null,{statusCode:200,body:{code:200,status:200,success:true,url,data:{url}}})
}};
${js}
const out={}
for(const source of Object.keys(init.sources)){
const u=await handler({source,action:'musicUrl',info:{type:'128k',musicInfo:{name:'demo',songmid:'999999999',hash:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',interval:'02:09'}}})
out[source]=u==='https://test.invalid/audio'
}
return Response.json(out)
}}`
process.stdout.write(script)
