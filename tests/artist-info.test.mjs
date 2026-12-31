import test from 'node:test'
import assert from 'node:assert/strict'
import {cleanArtistName,parseArtistInfoText,createArtistInfoFetcher} from '../src/providers/artist-info.js'

test('cleanArtistName rejects empty, overlong and multi-artist credits',()=>{
 assert.equal(cleanArtistName('  周杰伦  '),'周杰伦')
 assert.equal(cleanArtistName(''),'')
 assert.equal(cleanArtistName('周杰伦&李荣浩'),'')
 assert.equal(cleanArtistName('周杰伦、方文山'),'')
 assert.equal(cleanArtistName('Jay feat. Kanye'),'')
 assert.equal(cleanArtistName('a'.repeat(81)),'')
})

test('parseArtistInfoText decodes Kuwo single-quoted JSON, entities and validates image host',()=>{
 const raw=String.raw`{'name':'周杰伦','desc':'周杰伦（Jay&nbsp;Chou），&quot;歌手&quot;。\n\n代表作：A\\\\u0026B','hts_pic':'http://img3.kuwo.cn/star/starheads/240/a.jpg'}`
 const info=parseArtistInfoText(raw)
 assert.deepEqual(info,{
  biography:'周杰伦（Jay Chou），"歌手"。\n代表作：A&B',
  imageUrl:'https://img3.kuwo.cn/star/starheads/240/a.jpg'
 })
 assert.equal(parseArtistInfoText("{'total':'0','musiclist':[]}"),null)
 const badHost=parseArtistInfoText("{'name':'X','desc':'hello','hts_pic':'https://evil.example/a.jpg'}")
 assert.deepEqual(badHost,{biography:'hello',imageUrl:null})
})

test('createArtistInfoFetcher coalesces concurrent reads, caches hits and skips invalid names',async()=>{
 let calls=0
 const fetchInfo=createArtistInfoFetcher({
  readText:async()=>{
   calls++
   await new Promise(r=>setTimeout(r,5))
   return "{'name':'李荣浩','desc':'中国流行乐男歌手','hts_pic':'https://img1.kuwo.cn/star/starheads/240/b.jpg'}"
  }
 })
 const [a,b]=await Promise.all([fetchInfo('李荣浩'),fetchInfo('李荣浩')])
 assert.equal(calls,1)
 assert.deepEqual(a,b)
 const c=await fetchInfo('李荣浩')
 assert.equal(calls,1)
 assert.equal(c.biography,'中国流行乐男歌手')
 assert.equal(await fetchInfo('周杰伦&李荣浩'),null)
 assert.equal(calls,1)
})
