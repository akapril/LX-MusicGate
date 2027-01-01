import {isMix} from '../src/shared/recommendations.js'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {randomBytes,createHash} from 'node:crypto'
const base='http://127.0.0.1:18728'
const secret=JSON.parse(readFileSync('secret.json')).MUSIC_PASS
async function request(action,args='',method='POST',format='json',auth=true){
  const s=randomBytes(8).toString('hex')
  const t=createHash('md5').update(secret+s).digest('hex')
  const p=new URLSearchParams({u:'lx',v:'1.16.1',f:format,s,t:auth?t:'wrong',c:'test'})
  const fields=new URLSearchParams(args)
  if(method==='GET')for(const [k,v] of fields)p.append(k,v)
  const r=await fetch(base+'/rest/'+action+'.view?'+p,{method,redirect:'error',body:method==='GET'?null:fields})
  assert.equal(r.status,200)
  return format==='json'?(await r.json())['subsonic-response']:r.text()
}
const list=async()=> (await request('getPlaylists')).playlists.playlist.filter(x=>!isMix(x.id))
assert.equal((await request('createPlaylist','name=bad','POST','json',false)).error.code,40)
assert.equal((await list()).length,0)
const pl=(await request('createPlaylist','name=A%26B&songId=s1&songId=live&songId=s1')).playlist
assert.equal(pl.name,'A&B')
assert.equal(pl.songCount,3)
assert.equal(pl.duration,387)
const id=pl.id
assert.match(await request('getPlaylist',{id},'GET','xml'),/name="A&amp;B"/)
assert.equal((await request('star','id=s1&id=live&artistId=r1&albumId=a1','GET')).status,'ok')
assert.equal((await request('getStarred2')).starred2.song.length,2)
assert.equal((await request('getStarred')).starred.song.length,2)
assert((await request('getPlaylist',{id})).playlist.entry.every(e=>e.starred))
assert.equal((await request('search3',{query:'""'})).searchResult3.song.length>=2,true)
assert.equal((await request('unstar','id=s1&id=live&artistId=r1&albumId=a1')).status,'ok')
assert.equal((await request('getStarred2')).starred2.song.length,0)
assert.equal((await request('createPlaylist',{playlistId:id,name:'新名字'})).playlist.songCount,3)
assert.equal((await request('updatePlaylist','playlistId='+id+'&name=更新&songIndexToRemove=0&songIndexToRemove=2&songIdToAdd=s1&songIdToAdd=live')).status,'ok')
assert.deepEqual((await request('getPlaylist',{id})).playlist.entry.map(r=>r.id),['live','s1','live'])
assert.equal((await request('createPlaylist','playlistId='+id+'&songId=live&songId=s1','GET')).playlist.entry.length,2)
assert.equal((await request('deletePlaylist',{id})).status,'ok')
assert.equal((await list()).length,0)
console.log('REST PASS: authentication, GET + POST, XML, multi-value, stars, CRUD and order')
