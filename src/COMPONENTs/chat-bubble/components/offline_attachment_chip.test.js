import React from "react";
import { render,screen,fireEvent,waitFor } from "@testing-library/react";
import OfflineAttachmentChip from "./offline_attachment_chip";
test('loads a verified journal artifact on demand and exposes the original image',async()=>{
 const a={id:'id',name:'image.png',mimeType:'image/png',size:3,sha256:'a'.repeat(64),artifactRef:{schema:'unchain.artifact_ref.v1'},operationId:'run',chatId:'chat'};
 window.openboxOfflineAPI={readMedia:jest.fn(async()=>({type:'image',source:{media_type:'image/png',data:'YWJj'}}))};
 const create=URL.createObjectURL, revoke=URL.revokeObjectURL;URL.createObjectURL=jest.fn(()=> 'blob:test');URL.revokeObjectURL=jest.fn();
 const {unmount}=render(<OfflineAttachmentChip attachment={a} isDark />);
 fireEvent.click(screen.getByRole('button',{name:'image.png'}));
 await waitFor(()=>expect(screen.getByRole('img',{name:'image.png'})).toBeInTheDocument());
 expect(screen.getByRole('link',{name:'image.png'})).toHaveAttribute('download','image.png');
 expect(window.openboxOfflineAPI.readMedia).toHaveBeenCalledWith(expect.objectContaining({chat_id:'chat',operation_id:'run',artifact_ref:a.artifactRef}));
 unmount();expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:test');URL.createObjectURL=create;URL.revokeObjectURL=revoke;delete window.openboxOfflineAPI;
});
