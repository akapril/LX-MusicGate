import {build} from 'esbuild'

// The handlers import binary assets. Use the same Node target as the production build.
export async function loadWorker(entry='src/server/worker.js'){
 const {outputFiles}=await build({
  entryPoints:[entry],bundle:true,platform:'node',target:'node22',format:'esm',
  loader:{'.mp3':'binary','.wasm':'binary'},write:false
 })
 return import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'))
}
