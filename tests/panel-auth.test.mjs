import test from 'node:test'
import assert from 'node:assert/strict'
import {access} from '../src/settings/panel-auth.mjs'
import {createHmac,randomBytes} from 'node:crypto'
const opts={cloudOrigin:'https://settings.example.org',privateOrigin:'https://example.test',users:{lx:randomBytes(20).toString('hex'),guest:'guest-key'},key:randomBytes(32).toString('hex')}
const verify=origin=>access(new Request(opts.privateOrigin+'/api/sources',{headers:{origin}}),opts)
const sign=stamp=>'panel2.'+stamp+'.'+createHmac('sha256',opts.key).update('panel2.'+stamp+'.lx').digest('hex')
test('settings grants are origin-specific, expiring and authenticated',()=>{
 const local=verify(opts.privateOrigin),cloud=verify(opts.cloudOrigin),other=verify(opts.cloudOrigin+'.invalid')
 const valid=sign(Date.now())
 assert(local.check('lx',opts.users.lx))
 assert(!local.check('lx',valid))
 assert(!cloud.check('lx',opts.users.lx))
 assert(cloud.check('lx',valid))
 assert(!cloud.check('guest',valid))
 assert(!cloud.check('lx',sign(Date.now()-16*60*1000)))
 assert(!cloud.check('lx',valid+'!'))
 assert(!other.allowed&&!other.check('lx',valid)&&!other.check('lx',opts.users.lx))
 assert.equal(other.headers['Access-Control-Allow-Origin'],undefined)
 assert.equal(cloud.headers['Access-Control-Allow-Origin'],opts.cloudOrigin)
})
