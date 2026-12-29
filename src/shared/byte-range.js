// Resolve a single range against the indexed file before contacting the service.
export function span(range,size){
 if(range===null)return {first:0,last:size-1}
 const m=/^bytes=(\d{0,16})-(\d{0,16})$/i.exec(range)
 if(!m||(!m[1]&&!m[2]))return null
 const first=m[1]?Number(m[1]):Math.max(0,size-Number(m[2]))
 const last=m[1]&&m[2]?Math.min(size-1,Number(m[2])):size-1
 return first<=last?{first,last}:null
}
