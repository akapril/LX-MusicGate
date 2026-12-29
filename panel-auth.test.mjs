import test from 'node:test'
import assert from 'node:assert/strict'
import {access} from './panel-auth.mjs'
import {createHmac,randomBytes} from 'node:crypto'
const opts={cloudOrigin:'https://settings.example.org',privateOrigin:'https://example.test',pass:randomBytes(20).toString('hex'),key:randomBytes(32).toString('hex')}
const verify=origin=>access(new Request(opts.privateOrigin+'/api/sources',{headers:{origin}}),opts)
const sign=stamp=>'panel1.'+stamp+'.'+createHmac('sha256',opts.key).update('panel1.'+stamp).digest('hex')
test('settings grants are origin-specific, expiring and authenticated',()=>{
 const local=verify(opts.privateOrigin),cloud=verify(opts.cloudOrigin),other=verify(opts.cloudOrigin+'.invalid')
 const valid=sign(Date.now())
 assert(local.check(opts.pass))
 assert(!local.check(valid))
 assert(!cloud.check(opts.pass))
 assert(cloud.check(valid))
 assert(!cloud.check(sign(Date.now()-16*60*1000)))
 assert(!cloud.check(valid+'!'))
 assert(!other.allowed&&!other.check(valid)&&!other.check(opts.pass))
 assert.equal(other.headers['Access-Control-Allow-Origin'],undefined)
 assert.equal(cloud.headers['Access-Control-Allow-Origin'],opts.cloudOrigin)
})
