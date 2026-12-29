import {build} from 'esbuild'
import {readFileSync} from 'node:fs'

// The handlers import binary assets. Use the same Node target as the production build.
export async function loadWorker(entry='src/server/worker.js'){
 const {outputFiles}=await build({
  entryPoints:[entry],bundle:true,platform:'node',target:'node22',format:'esm',
  loader:{'.mp3':'binary'},write:false,
  // Match Wrangler's CompiledWasm binding when a Cloud test actually runs QuickJS.
  define:{'import.meta.url':JSON.stringify(import.meta.url)},
  plugins:[{name:'compiled-wasm',setup(builder){
   builder.onLoad({filter:/\.wasm$/},({path})=>({
    contents:'export default new WebAssembly.Module(Buffer.from("'+readFileSync(path).toString('base64')+'","base64"))'
   }))
  }}]
 })
 return import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'))
}
