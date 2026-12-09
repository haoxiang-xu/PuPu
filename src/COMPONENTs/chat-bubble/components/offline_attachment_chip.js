import { useEffect, useRef, useState } from "react";
import Button from "../../../BUILTIN_COMPONENTs/input/button";

// Only journal-backed artifacts use this path; the Main process verifies the
// chat/run identity, artifact reference and digest before returning bytes.
export default function OfflineAttachmentChip({ attachment, isDark }) {
  const [url,setUrl]=useState(""); const [error,setError]=useState(""); const [busy,setBusy]=useState(false);
  const current=useRef(""); const live=useRef(true);
  useEffect(()=>()=>{ live.current=false; if(current.current) URL.revokeObjectURL(current.current); },[]);
  const load=async()=>{
    if(busy || url) return;
    setBusy(true);setError("");
    try {
      const payload=await window.openboxOfflineAPI.readMedia({chat_id:attachment.chatId,operation_id:attachment.operationId,id:attachment.id,name:attachment.name,mime_type:attachment.mimeType,size:attachment.size,sha256:attachment.sha256,artifact_ref:attachment.artifactRef});
      if (!payload?.source?.data || payload.source.media_type !== attachment.mimeType) throw new Error("Unavailable");
      const raw=atob(payload.source.data); const bytes=new Uint8Array(raw.length);
      for(let i=0;i<raw.length;i+=1) bytes[i]=raw.charCodeAt(i);
      const next=URL.createObjectURL(new Blob([bytes],{type:attachment.mimeType}));
      if(!live.current){URL.revokeObjectURL(next);return;}
      current.current=next;setUrl(next);
    } catch (_) { if(live.current)setError("Attachment unavailable"); }
    finally { if(live.current)setBusy(false); }
  };
  return <span style={{display:"inline-grid",gap:4,maxWidth:260,color:isDark?"rgba(255,255,255,0.9)":"rgba(0,0,0,0.85)"}}>
    {!url ? <Button label={busy ? "Loading…" : attachment.name} disabled={busy} onClick={load} style={{fontSize:11,borderRadius:999,paddingVertical:3,paddingHorizontal:8}} />
      : <><a href={url} download={attachment.name} style={{color:"inherit",fontSize:11}}>{attachment.name}</a>
        {attachment.mimeType.startsWith("image/") && <img src={url} alt={attachment.name} style={{maxWidth:200,maxHeight:140,objectFit:"contain",borderRadius:6}} />}</>}
    {error && <span role="status" style={{fontSize:11}}>{error}</span>}
  </span>;
}
