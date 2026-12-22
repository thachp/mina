import {Failure} from "./store.ts";

const maxBytes=256*1024;
async function readPhoto(request:Request){
  if(request.headers.get("Content-Type")!=="image/jpeg")throw new Failure(415,"Choose a photo.");
  const size=Number(request.headers.get("Content-Length"));
  if(size>maxBytes)throw new Failure(413,"Photo is too large.");
  const reader=request.body?.getReader(), bytes=new Uint8Array(maxBytes);
  if(!reader)throw new Failure(400,"Choose a photo.");
  let length=0;
  try{
    for(;;){
      const next=await reader.read();
      if(next.done)break;
      if(length+next.value.byteLength>maxBytes){await reader.cancel();throw new Failure(413,"Photo is too large.");}
      bytes.set(next.value,length);length+=next.value.byteLength;
    }
  } finally {reader.releaseLock();}
  // Accept a single baseline JPEG scan and strip all application metadata
  // (EXIF, color profiles, thumbnails) and comments before storing it.
  if(length<20||bytes[0]!==255||bytes[1]!==216||bytes[length-2]!==255||bytes[length-1]!==217)throw new Failure(415,"Choose a valid JPEG photo.");
  let frame=false;
  const skip:Array<[number,number]>=[];
  for(let offset=2;offset+3<length;){
    const marker=bytes[offset+1], size=bytes[offset+2]*256+bytes[offset+3];
    const end=offset+2+size;
    if(bytes[offset]!==255||size<2||end>=length-2)break;
    if(marker===192){
      const height=bytes[offset+5]*256+bytes[offset+6],width=bytes[offset+7]*256+bytes[offset+8];
      if(frame||size<11||height<1||width<1||height>1280||width>1280)break;
      frame=true;
    } else if((marker>=224&&marker<=239)||marker===254) {
      skip.push([offset,end]);
    } else if(marker===218&&frame){
      // Canvas emits one scan. Permit only stuffed FF bytes or restart markers
      // until the final EOI; do not allow embedded metadata or a second image.
      for(let i=end;i<length-2;i++)if(bytes[i]===255){const code=bytes[++i];if(i>=length-2||(code!==0&&(code<208||code>215)))throw new Failure(415,"Choose a standard JPEG photo.");}
      const cleaned=new Uint8Array(length-skip.reduce((n,[a,b])=>n+b-a,0));
      let start=0,written=0;
      for(const [a,b] of skip){cleaned.set(bytes.subarray(start,a),written);written+=a-start;start=b;}
      cleaned.set(bytes.subarray(start,length),written);
      return cleaned.buffer;
    } else if(marker!==196&&marker!==219&&marker!==221)break;
    offset=end;
  }
  throw new Failure(415,"Choose a standard JPEG photo.");
}

export async function carePhoto(request:Request,db:D1Database,actor:string,eventId:string){
  const person=`FROM event e JOIN child c ON c.id=e.child_id JOIN membership m ON c.id=m.child_id
    WHERE e.id=? AND m.actor_id=? AND c.archived_at IS NULL`;
  const denied=()=>new Failure(404,"Photo unavailable.");
  const headers={"Cache-Control":"private, no-store","Content-Type":"image/jpeg","X-Content-Type-Options":"nosniff","Cross-Origin-Resource-Policy":"same-origin","Referrer-Policy":"no-referrer","Content-Security-Policy":"default-src 'none'; sandbox"};
  if(request.method==="GET"){
    const row=await db.prepare("SELECT p.photo FROM care_entry_photo p WHERE p.event_id=? AND EXISTS(SELECT 1 "+person+")").bind(eventId,eventId,actor).first<{photo:number[]}>();
    if(!row)throw denied();
    return new Response(Uint8Array.from(row.photo),{headers});
  }
  if(request.method==="POST"){
    const photo=await readPhoto(request);
    const {meta}=await db.prepare("INSERT INTO care_entry_photo (event_id,uploader_id,photo) SELECT ?,?,? WHERE EXISTS(SELECT 1 "+person+") ON CONFLICT DO NOTHING").bind(eventId,actor,photo,eventId,actor).run();
    if(!meta.changes){
      const allowed=await db.prepare("SELECT 1 AS allowed "+person).bind(eventId,actor).first();
      if(!allowed)throw denied();
      throw new Failure(409,"This entry already has a photo.");
    }
    return new Response(null,{status:201,headers:{"Cache-Control":"no-store"}});
  }
  const {meta}=await db.prepare("DELETE FROM care_entry_photo WHERE event_id=? AND EXISTS(SELECT 1 "+person+" AND (m.role='owner' OR care_entry_photo.uploader_id=m.actor_id))").bind(eventId,eventId,actor).run();
  if(!meta.changes)throw denied();
  return new Response(null,{status:204,headers:{"Cache-Control":"no-store"}});
}
