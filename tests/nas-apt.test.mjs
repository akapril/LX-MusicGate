import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

test('dependency installer retries failed downloads on Debian, restores sources and fails closed',t=>{
 assert.match(readFileSync('Dockerfile','utf8'),/RUN sh scripts\/install-media\.sh/)
 assert.match(readFileSync('.dockerignore','utf8'),/^!scripts\/install-media\.sh$/m)
 const dir=mkdtempSync(join(tmpdir(),'lx-mirror-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const file=join(dir,'debian.sources')
 const original='URIs: http://deb.debian.org/debian\nURIs: http://deb.debian.org/debian-security\n'
 writeFileSync(join(dir,'apt-get'),`#!/bin/sh
head -1 debian.sources
case "$*" in
 *--download-only*) if grep -q example debian.sources || [ "$FAIL" = all ]; then exit 1; fi ;;
 *install*) echo installed ;;
esac
`,{mode:0o700})
 const script=readFileSync('scripts/install-media.sh','utf8').replaceAll('/etc/apt/sources.list.d/debian.sources',file)
 const run=(mirror,fail='')=>{
  writeFileSync(file,original)
  const r=spawnSync('sh',['-c',script],{cwd:dir,encoding:'utf8',env:{PATH:dir+':'+process.env.PATH,DEBIAN_MIRROR:mirror,FAIL:fail}})
  assert.equal(readFileSync(file,'utf8'),original)
  return r
 }
 const result=run('mirror.example.org')
 assert.equal(result.status,0,result.stderr)
 assert.match(result.stdout,/mirror\.example\.org[\s\S]*deb\.debian\.org[\s\S]*installed/)
 assert.doesNotMatch(run('mirrors.ustc.edu.cn').stdout,/deb\.debian\.org/)
 assert.notEqual(run('mirror.example.org','all').status,0)
 assert.notEqual(run('bad|mirror').status,0)
})
