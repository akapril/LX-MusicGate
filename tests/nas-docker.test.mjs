import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {devNull} from 'node:os'
import {fileURLToPath} from 'node:url'

const cwd=fileURLToPath(new URL('../',import.meta.url))
const read=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8')
const service='lx-music-gate'
const nas='docker-compose.nas.yml'
const source='docker-compose.yml'
const image='ghcr.io/akapril/lx-musicgate:latest'
const links={
 LX_LAN_URL:'http://192.0.2.1:28080',
 LX_TAILSCALE_URL:'https://nas.test.ts.net:10443',
 LX_FUNNEL_URL:'https://nas.test.ts.net:10000'
}

// Resolve the actual manifests when Compose is available, without contacting
// the engine or reading any local .env, access keys or real login credentials.
const docker=(args,env={})=>spawnSync('docker',['compose',...args],{
 cwd,encoding:'utf8',env:{PATH:process.env.PATH,HOME:process.env.HOME,...env}
})
const compose=(file,env)=>docker(['--env-file',devNull,'-p','lx-test',...[file].flat().flatMap(path=>['-f',path]),'config','--format','json'],env)

test('NAS uses a persistent, non-root image without a build context or a Docker socket',()=>{
 const text=read(nas)
 assert.ok(text.includes(image))
 assert.match(text,/lxmg-data:\/app\/data/)
 assert.match(text,/127\.0\.0\.1/)
 assert.doesNotMatch(text,/\bbuild:|docker\.sock|privileged:|network_mode:|\bplatform:/)
 for(const file of [nas,source]){
  const manifest=read(file)
  assert.ok(manifest.includes('MUSIC_PASS:?'))
  assert.match(manifest,/LX_CONTAINER: ["']1["']/)
  for(const key of Object.keys(links))assert.ok(manifest.includes(key+': ${'+key+':-}'))
 }
})

if(docker(['version']).status===0)test('Compose config validates required secrets, access links, update image and persistent paths',()=>{
 for(const file of [nas,source]){
  const invalid=compose(file,{})
  assert.notEqual(invalid.status,0)
  assert.match(invalid.stderr,/MUSIC_PASS/)
  const env={MUSIC_PASS:crypto.randomUUID()}
  const render=vars=>{
   const proc=compose(file,{...env,...vars})
   assert.equal(proc.status,0,proc.stderr)
   return JSON.parse(proc.stdout).services[service]
  }
  const s=render({})
  assert.equal(s.environment.MUSIC_PASS,env.MUSIC_PASS)
  assert.equal(s.environment.LX_CONTAINER,'1')
  assert.equal(s.environment.LX_TAILSCALE_SERVE,'0')
  assert.equal(s.ports[0].target,18726)
  assert.equal(s.ports[0].published,'18726')
  assert.equal(s.restart,'unless-stopped')
  assert.equal(s.volumes[0].target,'/app/data')
  for(const k of Object.keys(links))assert.equal(s.environment[k],'')
  const custom=render({...links,LX_DOCKER_PORT:'28080',LX_DOCKER_BIND:'192.0.2.1',LX_NAS_IMAGE:'test/lx:abc'})
  for(const [k,v] of Object.entries(links))assert.equal(custom.environment[k],v)
  assert.equal(custom.ports[0].published,'28080')
  assert.deepEqual(custom.volumes,s.volumes)
  if(file===nas){
   const local=compose([nas,'docker-compose.nas.build.yml'],{...env,LX_NPM_REGISTRY:'https://example.org'})
   assert.equal(local.status,0,local.stderr)
   const build=JSON.parse(local.stdout).services[service]
   assert.equal(build.image,'lx-music-gate:nas-local')
   assert.equal(build.build.args.LX_NPM_REGISTRY,'https://example.org')
   assert.deepEqual(build.volumes,s.volumes)
   assert.deepEqual(build.ports,s.ports)
   assert.equal(s.image,image)
   assert.equal(s.build,undefined)
   assert.equal(s.volumes[0].type,'volume')
   assert.equal(s.ports[0].host_ip,'127.0.0.1')
   assert.equal(custom.image,'test/lx:abc')
   assert.equal(custom.ports[0].host_ip,'192.0.2.1')
  }else{
   assert.equal(s.volumes[0].type,'bind')
   assert.ok(s.build.context)
  }
 }
})

test('runtime owns its volume, has backup and health tools, and excludes host data and dev packages',()=>{
 const spec=read('Dockerfile')
 assert.match(spec,/USER node\b/)
 assert.match(spec,/install -d -m 0700 -o node -g node \/app\/data/)
 assert.match(spec,/HEALTHCHECK .*\/settings/)
 assert.match(spec,/COPY .*scripts\/data-backup.mjs/)
 assert.match(spec,/npm prune --omit=dev/)
 assert.doesNotMatch(spec,/COPY \. \./)
})

test('container publication needs manual opt-in and both supported CPU platforms',()=>{
 const workflow=read('.github/workflows/nas-image.yml')
 assert.match(workflow,/workflow_dispatch:/)
 assert.doesNotMatch(workflow,/^  (?:push|pull_request|schedule):/m)
 assert.ok(workflow.includes('linux/amd64,linux/arm64'))
 assert.ok(workflow.includes("github.ref == 'refs/heads/main'"))
 assert.ok(workflow.includes('inputs.publish'))
 assert.ok(workflow.indexOf('docker run --rm')>0)
 assert.ok(workflow.indexOf('docker run --rm')<workflow.indexOf('docker/login-action'))
 assert.match(workflow,/--network none/)
 assert.match(workflow,/new DatabaseSync/)
 assert.match(workflow,/default: false/)
 assert.match(workflow,/\bsha-\$\{\{ github.sha \}\}/)
})

test('NAS builds use the tested mirror first, with explicit override and official fallback',()=>{
 const file=[nas,'docker-compose.nas.build.yml']
 assert.match(read(file[1]),/DEBIAN_MIRROR:-mirrors\.ustc\.edu\.cn/)
 if(docker(['version']).status!==0)return
 for(const mirror of ['','mirror.example.org']){
  const result=compose(file,{MUSIC_PASS:crypto.randomUUID(),DEBIAN_MIRROR:mirror})
  assert.equal(result.status,0,result.stderr)
  assert.equal(JSON.parse(result.stdout).services[service].build.args.DEBIAN_MIRROR,mirror||'mirrors.ustc.edu.cn')
 }
})

test('Buildx checks the bundle natively before running each target image',()=>{
 const workflow=read('.github/workflows/nas-image.yml')
 assert.match(workflow,/FROM --platform=\$BUILDPLATFORM node:22-slim AS builder/)
 assert.match(workflow,/docker buildx build -f Dockerfile.ci --platform "linux\/\$arch"/)
 assert.match(workflow,/file: Dockerfile.ci/)
 assert.match(workflow,/docker run --rm --platform "linux\/\$arch"/)
})
