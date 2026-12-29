import test from 'node:test'
import assert from 'node:assert/strict'
import {gzipSync} from 'node:zlib'
import {parseLX,parseRows} from '../src/library/lx-import.mjs'
const song={
  id:'wy_42',source:'wy',name:'一首歌',singer:'歌手',interval:'03:05',
  meta:{songId:42,albumName:'专辑',picUrl:'https://invalid.example/secret',toggleMusicInfo:{id:'other'}}
}
const expected={source:'wy',sourceId:'42',title:'一首歌',artist:'歌手',album:'专辑',duration:185}
const love={id:'love',name:'我的收藏',list:[song]}
const def={id:'default',name:'试听列表',list:[]}
const favorites={name:'我的收藏',favorite:true,tracks:[expected]}
const raw=JSON.stringify
const encoded=x=>gzipSync(raw(x))
test('desktop + mobile gzip single export, old plain JSON and double serialization',()=>{
  const data={type:'playListPart_v2',data:love}
  for(const v of [raw(data),'\uFEFF'+raw(data),Buffer.from(raw(data)),encoded(data),encoded(raw(data))]){
    assert.deepEqual(parseLX(v),[favorites])
  }
})
test('complete and list-only exports preserve list order, repetitions and ignore backup settings',()=>{
  const lists=[def,love,{name:'通勤',id:'x',list:[song,song]}]
  for(const v of [{type:'allData_v2',playList:lists,setting:{secret:'private'}},
                  {type:'playList_v2',data:lists},lists]){
    assert.deepEqual(parseLX(encoded(v)),[{name:'试听列表',tracks:[]},favorites,
      {name:'通勤',tracks:[expected,expected]}])
  }
})
test('legacy spellings, QQ MID and historical list shapes',()=>{
  const old={name:'测试',source:'tx',songId:42,songmid:'003x_Mid',interval:'01:03:04',albumName:'唱片'}
  const list={...def,list:[old]}
  for(const v of [{type:'defautlList',data:list},{type:'playListPart',data:list},
      {type:'allData',defaultList:list},{type:'allData',playList:[list]},{type:'playList',data:[list]}]){
    assert.deepEqual(parseLX(raw(v))[0].tracks[0],{source:'tx',sourceId:'003x_Mid',refs:{mid:'003x_Mid',numericId:'42'},title:'测试',artist:'',album:'唱片',duration:3784})
  }
})
test('userList, flat builtin arrays and JSON-encoded meta from the desktop database',()=>{
  const list={id:'x',name:'X',tracks:[{...song,meta:raw(song.meta)}]}
  const data={defaultList:[],loveList:[song],userList:[list]}
  const result=[{name:'试听列表',tracks:[]},favorites,{name:'X',tracks:[expected]}]
  assert.deepEqual(parseLX(raw(data)),result)
  assert.deepEqual(parseLX(raw({type:'myList',data})),result)
  assert.deepEqual(parseRows([list]),result.slice(2))
  assert.deepEqual(parseRows(result),result)
})
test('platform IDs stay strings, local paths are never returned',()=>{
  const list={name:'A',list:[{source:'local',meta:{filePath:'/secret'}},
    {source:'mg',name:'1',meta:{copyrightId:'0000123'}},
    {source:'kw',id:'kw_456',name:'2'},
    {source:'kg',name:'3',meta:{songId:123,hash:'ABCD'}}]}
  const result=parseLX(raw(list))[0]
  assert.equal(result.skippedLocal,1)
  assert.deepEqual(result.tracks.map(t=>t.sourceId),['0000123','456','123'])
  assert(!raw(result).includes('/secret'))
})
test('empty, malformed, script, unsafe fields, invalid gzip and UTF-8 fail closed',()=>{
  for(const text of ['',raw({}),raw({type:'setting',playList:[love]}),
    raw({name:'X',list:[{...song,source:'unknown'}]}),
    raw({name:'X',list:[{...song,meta:{songId:1e20}}]}),
    raw({name:'X',list:[{...song,interval:'01:93'}]}),
    raw({name:'X',list:[{...song,name:'https://invalid.example/private'}]}),
    raw({name:'X',list:[{...song,meta:{songId:'../data'}}]}),
    'globalThis.probe="secret-value"',Buffer.from([0xff]),Buffer.from([31,139,0])]){
    assert.throws(()=>parseLX(text),e=>e instanceof TypeError&&!e.message.includes('secret-value'))
  }
  assert.equal(globalThis.probe,undefined)
})
test('resource limits before parsing, after decompression and while walking arrays',()=>{
  assert.throws(()=>parseRows(Array(1001).fill(def)),/1000/)
  assert.throws(()=>parseRows([{name:'x',list:Array(100001)}]),/100000/)
  const tooLong=Buffer.alloc(32*1024*1024+1,0x20)
  assert.throws(()=>parseLX(tooLong),/32 MiB/)
  assert.throws(()=>parseLX(gzipSync(tooLong)),/32 MiB/)
})
