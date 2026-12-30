// Bootstrap with the operator's Node even when npm itself runs under an older nvm default.
import {readFileSync,existsSync} from 'node:fs'
import {dirname} from 'node:path'
import {spawnSync} from 'node:child_process'

const file='release.local.json'
if(!existsSync(file))throw Error('请先按 docs/release.md 创建 release.local.json')
const config=JSON.parse(readFileSync(file,'utf8'))
const runtime=config.nodeBin||process.execPath
const env={...process.env,WRANGLER_SEND_METRICS:'false'}
if(config.nodeBin)env.PATH=dirname(runtime)+':'+env.PATH
if(config.proxy){
 env.HTTP_PROXY=env.HTTPS_PROXY=config.proxy
 env.NO_PROXY='localhost,127.0.0.1,::1'
 env.NODE_USE_ENV_PROXY='1'
}
const child=spawnSync(runtime,['scripts/release/run.mjs',...process.argv.slice(2)],{env,stdio:'inherit'})
if(child.error)throw child.error
process.exitCode=child.status??1
