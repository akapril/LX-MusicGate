import {execFileSync} from 'node:child_process'
import {mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync,utimesSync} from 'node:fs'
import {dirname,join,resolve} from 'node:path'
import {build} from 'esbuild'

const target=resolve(process.argv[2]||'dist/functiongraph-standalone.zip')
mkdirSync(dirname(target),{recursive:true})
const cwd=mkdtempSync(join(dirname(target),'.lx-standalone-'))
try{
 const outfile=join(cwd,'index.js')
 await build({
  entryPoints:['src/functiongraph/standalone.mjs'],bundle:true,platform:'node',target:'node22',
  format:'cjs',outfile,loader:{'.sql':'text','.mp3':'binary'},
  inject:['src/functiongraph/standalone-fetch.mjs'],
  banner:{js:'const bundleURL=require("node:url").pathToFileURL(__filename).href;'},
  define:{'import.meta.url':'bundleURL'},
  plugins:[{name:'compiled-wasm',setup(builder){
   builder.onLoad({filter:/\.wasm$/},({path})=>({
    contents:'export default new WebAssembly.Module(Buffer.from("'+readFileSync(path).toString('base64')+'","base64"))'
   }))
  }}]
 })
 // Stable timestamps allow the deployer to verify and reuse an unchanged ZIP.
 utimesSync(outfile,946684800,946684800)
 execFileSync('zip',['-qX','function.zip','index.js'],{cwd,env:{...process.env,TZ:'UTC'}})
 renameSync(join(cwd,'function.zip'),target)
 console.log('FunctionGraph standalone ZIP',target)
}finally{rmSync(cwd,{recursive:true,force:true})}
