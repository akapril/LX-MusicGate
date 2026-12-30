import {execFileSync} from 'node:child_process'
import {mkdirSync,mkdtempSync,renameSync,rmSync} from 'node:fs'
import {dirname,join,resolve} from 'node:path'
import {build} from 'esbuild'

// Start with a new archive every time. Updating an old ZIP could retain unrelated files.
const target=resolve(process.argv[2]||'dist/functiongraph.zip')
mkdirSync(dirname(target),{recursive:true})
const cwd=mkdtempSync(join(dirname(target),'.fg-'))
try{
 await build({entryPoints:['src/functiongraph/handler.mjs'],bundle:true,platform:'node',target:'node20',
  format:'cjs',outfile:join(cwd,'index.js')})
 execFileSync('zip',['-qX','functiongraph.zip','index.js'],{cwd})
 renameSync(join(cwd,'functiongraph.zip'),target)
 console.log('FunctionGraph ZIP',target)
}finally{rmSync(cwd,{recursive:true,force:true})}
