import {DatabaseSync} from 'node:sqlite'

// The cloud service uses the D1 statement interface. Keep one connection per
// invocation so a completed request can be persisted as a single SQLite file.
export function openDatabase(file,schema){
 const sql=new DatabaseSync(file)
 try{
  sql.exec('PRAGMA journal_mode=DELETE; PRAGMA foreign_keys=ON;')
  sql.exec(schema)
 }catch(error){
  sql.close()
  throw error
 }
 const counters=sql.prepare('SELECT total_changes() AS total, changes() AS affected')
 const commands=new WeakMap()
 function prepare(query){
  const statement=sql.prepare(query)
  function bind(...args){
   function execute(){
    // D1 batch can mix reads, conditional writes and RETURNING statements.
    // changes() alone would report the preceding write for a SELECT.
    const before=counters.get().total
    const results=statement.all(...args)
    const {total,affected}=counters.get()
    return {success:true,results,meta:{changes:total===before?0:affected}}
   }
   const command={bind,first:async()=>statement.get(...args)??null,all:async()=>execute(),run:async()=>execute()}
   commands.set(command,execute)
   return command
  }
  return bind()
 }
 async function batch(statements){
  // No await inside the transaction. Other requests cannot join this batch.
  sql.exec('BEGIN')
  try{
   const results=statements.map(command=>commands.get(command)())
   sql.exec('COMMIT')
   return results
  }catch(error){
   sql.exec('ROLLBACK')
   throw error
  }
 }
 return {db:{prepare,batch},close:()=>sql.close()}
}
