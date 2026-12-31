import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

test('NAS build stages inherit the selected architecture without automatic platform arguments',()=>{
 const dockerfile=readFileSync(new URL('../Dockerfile',import.meta.url),'utf8')
 const stages=dockerfile.match(/^\s*FROM\s+.+$/gim)??[]
 assert.ok(stages.length>=2)
 for(const stage of stages){
  // DSM's legacy builder expands BuildKit platform arguments to an empty value.
  // Explicit CPU names would also break native builds on the other NAS architecture.
  assert.doesNotMatch(stage,/\s--platform(?:=|\s)/i)
 }
})
