import { render, screen } from '@testing-library/react';
import { ConfigContext } from '../../../CONTAINERs/config/context';
import AssistantMessageBody from '../../../COMPONENTs/chat-bubble/components/assistant_message_body';
import { projectCliActivityMessages } from './cli_activity_projection';
const original = Object.freeze([Object.freeze({id:'user',role:'user',content:'hello',createdAt:1})]);
const active = {chatId:'chat',runId:'original-run',waiting:false,uncertain:false};
test('runs the existing assistant spinner without writing an assistant to canonical messages',()=>{
 const projected=projectCliActivityMessages(original,active,'chat');
 expect(original).toHaveLength(1);expect(projected).toHaveLength(2);
 expect(projected[1]).toMatchObject({role:'assistant',status:'streaming',content:''});
 render(<ConfigContext.Provider value={{theme:{},onThemeMode:'light_mode'}}>
   <AssistantMessageBody message={projected[1]} theme={{}} />
 </ConfigContext.Provider>);
 expect(screen.getByRole('status',{name:'Loading'})).toBeInTheDocument();
 expect(projectCliActivityMessages(projected,active,'chat')).toBe(projected);
});
test.each([null,{...active,chatId:'different'}, {...active,waiting:true},{...active,uncertain:true}])('does not spin for inactive, foreign, waiting or unknown runs %#',activity=>{
 expect(projectCliActivityMessages(original,activity,'chat')).toBe(original);
});
test('completion or a new run removes the view-only activity for the old run',()=>{
 const first=projectCliActivityMessages(original,active,'chat');
 expect(projectCliActivityMessages(original,null,'chat')).toBe(original);
 const second=projectCliActivityMessages(original,{...active,runId:'second-run'},'chat');
 expect(second[1].id).not.toBe(first[1].id);expect(original).toHaveLength(1);
});
