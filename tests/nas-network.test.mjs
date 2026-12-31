import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,readFileSync,writeFileSync,existsSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'

function fixture(t){
 const cwd=mkdtempSync(join(tmpdir(),'lx-bridge-'))
 t.after(()=>rmSync(cwd,{force:true,recursive:true}))
 const bin=(name,source)=>writeFileSync(join(cwd,name),'#!/bin/sh\n'+source,{mode:0o700})
 bin('ip','echo "10.244.0.0/16 dev vpn"; echo "default via 192.168.0.1"')
 bin('docker',`echo "$*" >>calls
case "$*" in
 "network ls -q") echo id;;
 "network inspect "*) echo "10.245.0.0/16";;
 *local.yml*) exit 0;;
 *up*) echo "$problem" >&2;exit 17;;
esac`)
 const local=join(cwd,'docker-compose.nas.local.yml')
 const run=(problem='could not find an available, non-overlapping IPv4 address pool among the defaults',args=['--source','up','-d'])=>
  spawnSync('sh',[resolve('scripts/nas-compose.sh'),...args],{cwd,encoding:'utf8',env:{PATH:cwd+':'+process.env.PATH,problem}})
 return {run,local,bin,calls:()=>readFileSync(join(cwd,'calls'),'utf8')}
}

test('only pool exhaustion triggers a retry, excluding routed and reserved networks, and reusing the result',t=>{
 const {run,local,calls}=fixture(t)
 const result=run()
 assert.equal(result.status,0,result.stderr)
 const config=readFileSync(local,'utf8')
 assert.match(config,/subnet: 10\.246\.0\.0\/29/)
 assert.match(calls(),/nas.build.yml -f docker-compose.nas.local.yml up -d/)
 assert.equal(run('', ['ps']).status,0)
 assert.match(calls(),/nas.local.yml ps/)
 assert.equal(calls().match(/network ls/g).length,1)
})
test('unrelated failures and unavailable routing data leave the deployment alone',t=>{
 const {run,local,bin}=fixture(t)
 assert.equal(run('permission denied').status,17)
 assert.ok(!existsSync(local))
 bin('ip','exit 1')
 assert.notEqual(run().status,0)
 assert.ok(!existsSync(local))
 bin('ip','echo "10.0.0.0/8 dev vpn"')
 assert.notEqual(run().status,0)
 assert.ok(!existsSync(local))
})
