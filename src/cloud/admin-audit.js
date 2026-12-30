import {auditLimit} from '../shared/admin-audit.js'

const schema='CREATE TABLE IF NOT EXISTS admin_audit (id INTEGER PRIMARY KEY, event TEXT NOT NULL)'
export function cloudAudit(db){
 async function query(run){
  try{return await run()}
  catch(error){
   if(!/no such table: (?:main\.)?admin_audit\b/i.test(String(error.message)))throw error
   await db.prepare(schema).run()
   return run()
  }
 }
 return {
  read:()=>query(async()=>{
   const rows=await db.prepare('SELECT event FROM admin_audit ORDER BY id DESC LIMIT ?').bind(auditLimit).all()
   return rows.results.map(row=>JSON.parse(row.event))
  }),
  append:entry=>query(()=>db.batch([
   db.prepare('INSERT INTO admin_audit(event) VALUES(?)').bind(JSON.stringify(entry)),
   db.prepare('DELETE FROM admin_audit WHERE id <= (SELECT MAX(id) FROM admin_audit) - ?').bind(auditLimit)
  ]))
 }
}
