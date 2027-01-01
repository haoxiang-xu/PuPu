import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import BuilderTestPanel from './builder_test_panel';
import {api} from '../../../../../SERVICEs/api';
import { builderTestCommand } from '../../../../../SERVICEs/builder_test_api';
jest.mock('../../../../../SERVICEs/builder_test_api',()=>({builderTestCommand:jest.fn()}));
jest.mock('../skeleton_resources',()=>({...jest.requireActual('../skeleton_resources'),kernel_profiles:jest.fn()}));
const {kernel_profiles}=require('../skeleton_resources');

const document={schema_version:1,id:'agent-demo',kind:'agent',name:'Demo',nodes:[],edges:[]};
const session={document,resource_id:'agent-demo',edit_token:'edit-A',open_id:1,dirty:false,status:'ready',saving:false};
/* A Workflow's Run is offered twice, in the header's corner and at the
   panel's foot: the two are one action in one state. */
const runButtons=()=>{const buttons=screen.getAllByRole('button',{name:'Run',exact:true});expect(buttons).toHaveLength(2);return buttons;};
const bottomRun=()=>runButtons()[1];
const opened={schema:'pupu.builder-test.v1',session:{id:'builder-test-demo',resource_id:'agent-demo',kind:'agent'},runs:[]};
const completed={...opened,runs:[{id:'builder-run-one',request_id:'req-1',edit_token:'edit-A',definition_digest:'a'.repeat(64),
  inputs:{message:'hello'},status:'completed',output:{message:'reply'},error:null,pending:null,graphs:[],events:[],trace_complete:true}]};
beforeEach(()=>{builderTestCommand.mockReset();builderTestCommand.mockResolvedValue(opened);kernel_profiles.mockReset();kernel_profiles.mockResolvedValue({ok:false});});
/* The Agent composer is the chat's own: its text box is named by its
   placeholder, and Enter sends. */
const composer=()=>screen.getByRole('textbox',{name:/^Message this Agent…/});
const send=()=>fireEvent.keyDown(composer(),{key:'Enter'});

const harness=(engine='codex')=>({
  schema:'pupu.builder-cli-harness.v1',engine,platform:'darwin-arm64',
  host_contract:'openbox.offline.capabilities.v1',credential_ref:'local-account',
  workspace_ref:'project-workspace',
});

test.each([['codex','Codex'],['claude','Claude Code']])(
  'the %s fixture preserves its choice on reopen without starting a legacy test',
  (id,label)=>{
    const onCheck=jest.fn();
    // A fixture of the future authoring aggregate, not an Unchain Save.
    const snapshot=JSON.stringify({...session,cli_harness:harness(id)});
    const first=render(<BuilderTestPanel active session={JSON.parse(snapshot)} onCheck={onCheck} isDark={false}/>);
    expect(screen.getByRole('alert')).toHaveTextContent(`requires ${label}`);
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    first.unmount();
    render(<BuilderTestPanel active session={JSON.parse(snapshot)} onCheck={onCheck} isDark={false}/>);
    expect(screen.getByRole('alert')).toHaveTextContent(`requires ${label}`);
    expect(onCheck).not.toHaveBeenCalled();
    expect(builderTestCommand).not.toHaveBeenCalled();
  },
);

test.each([
  ['invalid shape',null],
  ['unknown engine',{...harness(),engine:'other'}],
  ['wrong platform',{...harness(),platform:'darwin-x64'}],
  ['wrong Host contract',{...harness(),host_contract:'openbox.offline.capabilities.v2'}],
  ['wrong requirement schema',{...harness(),schema:'pupu.builder-cli-harness.v2'}],
  ['raw credential field',{...harness(),token:'fixture-only'}],
  ['workspace path',{...harness(),workspace_ref:'/tmp/fixture'}],
])('a CLI requirement with %s does not fall back to the ordinary Builder path',(_reason,requirement)=>{
  render(<BuilderTestPanel active session={{...session,cli_harness:requirement}} isDark={false}/>);
  expect(screen.getByRole('alert')).toHaveTextContent(/harness requirement is invalid or unsupported/i);
  expect(builderTestCommand).not.toHaveBeenCalled();
});

test('a misplaced CLI requirement is blocked instead of being read as a legacy Agent',()=>{
  const misplaced={...session,document:{...document,cli_harness:harness()}};
  render(<BuilderTestPanel active session={misplaced} isDark={false}/>);
  expect(screen.getByRole('alert')).toHaveTextContent(/harness requirement is invalid or unsupported/i);
  expect(builderTestCommand).not.toHaveBeenCalled();
});

test('a new CLI requirement returned by Save fences a pending Save and test before Open',async()=>{
  const onSave=jest.fn().mockResolvedValue({...session,cli_harness:harness()});
  render(<BuilderTestPanel active session={{...session,dirty:true,edit_token:null}} onSave={onSave} isDark={false}/>);
  fireEvent.change(composer(),{target:{value:'stay here'}});
  send();
  await screen.findByText(/requires Codex/);
  expect(onSave).toHaveBeenCalledTimes(1);
  expect(builderTestCommand).not.toHaveBeenCalled();
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
});

test('an engine edit detaches the old pending approval without acting on it',async()=>{
  const pending={interaction_id:'native-approval',kind:'tool_approval',status:'awaiting_response',
    payload:{tool_name:'web_fetch'},subject:{},presentation:{trace_frame:null,
      tool_call:{confirmation_id:'native-approval',tool_display_name:'web_fetch',arguments:{url:'https://example.test'}}}};
  builderTestCommand.mockResolvedValue({...completed,runs:[
    {...completed.runs[0],status:'waiting',output:null,pending},
  ]});
  const {rerender}=render(<BuilderTestPanel active session={session} isDark={false}/>);
  expect(await screen.findByRole('button',{name:'Allow once'})).toBeInTheDocument();
  rerender(<BuilderTestPanel active session={{...session,dirty:true,cli_harness:harness('claude')}} isDark={false}/>);
  expect(screen.getByRole('alert')).toHaveTextContent(/requires Claude Code/);
  expect(screen.queryByRole('button',{name:'Allow once'})).not.toBeInTheDocument();
  expect(builderTestCommand.mock.calls.every(([request])=>['open','read'].includes(request.op))).toBe(true);
});

test('an incomplete Agent trace retains its disclosure', async()=>{
  builderTestCommand.mockResolvedValue({...completed,runs:[{...completed.runs[0],trace_complete:false}]});
  render(<BuilderTestPanel active session={session} isDark={false}/>);
  expect(await screen.findByText(/Trace display limit reached/)).toBeInTheDocument();
});

test('an initial read failure offers a retry without reopening',async()=>{
  builderTestCommand.mockRejectedValueOnce({code:'host_not_ready',message:'temporarily unavailable',status:503});
  render(<BuilderTestPanel active session={session} isDark={false}/>);
  const refresh=await screen.findByRole('button',{name:'Refresh'});
  builderTestCommand.mockResolvedValue(opened);
  fireEvent.click(refresh);
  await waitFor(()=>expect(builderTestCommand).toHaveBeenCalledTimes(2));
  fireEvent.change(composer(),{target:{value:'try again'}});
  builderTestCommand.mockResolvedValue(completed);
  send();
  await screen.findByText('reply');
});

test('a final refusal survives a successful poll of the same pending interaction',async()=>{
  jest.useFakeTimers();
  const pendingRun={...completed.runs[0],status:'waiting',output:null,pending:{interaction_id:'approval-poll',kind:'tool_approval',status:'awaiting_response',
    payload:{tool_name:'web_fetch'},subject:{},presentation:{trace_frame:null,tool_call:{confirmation_id:'approval-poll',tool_display_name:'web_fetch',arguments:{url:'https://example.test'}}}}};
  const waiting={...opened,runs:[pendingRun]};
  builderTestCommand.mockImplementation(async request=>{
    if(request.op==='respond')throw {code:'skeleton_interaction_request_missing',message:'Request missing',status:409};
    return JSON.parse(JSON.stringify(waiting));
  });
  const rendered=render(<BuilderTestPanel active session={session} isDark={false}/>);
  try{
    fireEvent.click(await screen.findByRole('button',{name:'Allow once'}));
    await waitFor(()=>expect(screen.queryByRole('button',{name:'Allow once'})).not.toBeInTheDocument());
    await act(async()=>{jest.advanceTimersByTime(750);});
    expect(builderTestCommand.mock.calls.some(([request])=>request.op==='read')).toBe(true);
    expect(screen.queryByRole('button',{name:'Allow once'})).not.toBeInTheDocument();
    builderTestCommand.mockRejectedValueOnce({code:'host_not_ready',message:'temporary read failure',status:503});
    await act(async()=>{jest.advanceTimersByTime(750);});
    expect(builderTestCommand.mock.calls.filter(([request])=>request.op==='read').length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByRole('button',{name:'Allow once'})).not.toBeInTheDocument();
    await act(async()=>{jest.advanceTimersByTime(1500);});
    expect(screen.queryByRole('button',{name:'Allow once'})).not.toBeInTheDocument();
    builderTestCommand.mockResolvedValue(completed);
    await act(async()=>{jest.advanceTimersByTime(750);});
    expect(screen.getByText('reply')).toBeInTheDocument();
    expect(screen.queryByTestId('test-run-request-problem')).not.toBeInTheDocument();
  }finally{rendered.unmount();jest.useRealTimers();}
});

test('opening only reads; explicit send uses a dedicated session and exact saved token',async()=>{
  render(<BuilderTestPanel active session={session} isDark={false} onSave={jest.fn()} />);
  await waitFor(()=>expect(builderTestCommand).toHaveBeenCalledWith({op:'open',resource_id:'agent-demo',kind:'agent'}));
  expect(builderTestCommand.mock.calls.filter(([request])=>request.op==='start')).toHaveLength(0);
  fireEvent.change(composer(),{target:{value:'hello'}});
  builderTestCommand.mockResolvedValue(completed);
  send();
  await screen.findByText('reply');
  expect(builderTestCommand).toHaveBeenLastCalledWith(expect.objectContaining({op:'start',session_id:'builder-test-demo',resource_id:'agent-demo',
    expected_edit_token:'edit-A',inputs:{message:'hello'}}));
});

test('save conflict preserves arguments and never starts the old draft',async()=>{
  const onSave=jest.fn().mockResolvedValue({...session,dirty:true,conflict:{code:'edit_conflict'}});
  render(<BuilderTestPanel active session={{...session,dirty:true}} isDark={false} onSave={onSave} />);
  await screen.findByRole('textbox',{name:/^Message this Agent…/});
  fireEvent.change(composer(),{target:{value:'keep this'}});
  send();
  await waitFor(()=>expect(onSave).toHaveBeenCalledTimes(1));
  expect(builderTestCommand.mock.calls.some(([request])=>request.op==='start')).toBe(false);
  expect(composer()).toHaveValue('keep this');
});

test('closing detaches without Stop and reopens the same completed session',async()=>{
  builderTestCommand.mockResolvedValue(completed);
  const {rerender}=render(<BuilderTestPanel active session={session} isDark={false} />);
  await screen.findByText('reply');
  rerender(<BuilderTestPanel active={false} session={session} isDark={false} />);
  rerender(<BuilderTestPanel active session={session} isDark={false} />);
  expect(builderTestCommand.mock.calls.some(([request])=>['start','cancel','respond'].includes(request.op))).toBe(false);
  expect(screen.getByText('reply')).toBeInTheDocument();
});

test('late open replies cannot populate another resource',async()=>{
  let resolve;
  builderTestCommand.mockImplementationOnce(()=>new Promise(done=>{resolve=done;})).mockResolvedValue({...opened,session:{...opened.session,resource_id:'other'}});
  const {rerender}=render(<BuilderTestPanel active session={session} isDark={false} />);
  rerender(<BuilderTestPanel active session={{...session,resource_id:'other',open_id:2,document:{...document,id:'other'}}} isDark={false} />);
  await act(async()=>resolve(completed));
  expect(screen.queryByText('reply')).not.toBeInTheDocument();
});

test('saving a new draft continues the same explicit test action after the save rerender',async()=>{
  builderTestCommand.mockImplementation(async request=>request.op==='start'?completed:opened);
  function NewDraft(){
    const [editor,setEditor]=React.useState({...session,resource_id:null,edit_token:null,dirty:true});
    const save=async()=>{setEditor(session);await Promise.resolve();return session;};
    return <BuilderTestPanel active session={editor} isDark={false} onSave={save}/>;
  }
  render(<NewDraft/>);
  fireEvent.change(composer(),{target:{value:'new draft'}});
  send();
  await screen.findByText('reply');
  expect(builderTestCommand.mock.calls.filter(([request])=>request.op==='start')).toHaveLength(1);
});

test('an unconfirmed start is looked up, never automatically sent again',async()=>{
  render(<BuilderTestPanel active session={session} isDark={false}/>);
  await waitFor(()=>expect(builderTestCommand).toHaveBeenCalledTimes(1));
  fireEvent.change(composer(),{target:{value:'send once'}});
  builderTestCommand.mockRejectedValueOnce(Object.assign(new Error('unconfirmed'),{code:'builder_test_unconfirmed'}));
  send();
  await screen.findByRole('alert');
  send();
  expect(builderTestCommand.mock.calls.filter(([request])=>request.op==='start')).toHaveLength(1);
  builderTestCommand.mockResolvedValue(completed);
  fireEvent.click(screen.getByRole('button',{name:'Refresh'}));
  await screen.findByText('reply');
  expect(builderTestCommand.mock.calls.filter(([request])=>request.op==='start')).toHaveLength(1);
  expect(builderTestCommand).toHaveBeenLastCalledWith({op:'read',session_id:'builder-test-demo',resource_id:'agent-demo'});
});


test('the real v1 toolkit catalog name is submitted as the toolkit identity',async()=>{
  const catalog=jest.spyOn(api.unchain,'getToolkitCatalog').mockResolvedValue({toolkits:[{name:'core',tools:[]}],artifactKinds:[],count:1,source:'unchain'});
  try{
    builderTestCommand.mockResolvedValue(workflowOpened);
    render(<BuilderTestPanel active session={workflowSession()} isDark={false}/>);
    await waitFor(()=>expect(builderTestCommand).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button',{name:'Run settings'}));
    await act(async()=>{await Promise.resolve();});
    await waitFor(()=>expect(catalog).toHaveBeenCalledTimes(1));
    fireEvent.keyDown(screen.getAllByRole('combobox')[1],{key:'ArrowDown'});
    await act(async()=>{await Promise.resolve();});
    fireEvent.keyDown(screen.getAllByRole('combobox')[1],{key:'ArrowDown'});
    fireEvent.keyDown(screen.getAllByRole('combobox')[1],{key:'Enter'});
    fireEvent.keyDown(screen.getAllByRole('combobox')[1],{key:'Escape'});
    fireEvent.change(screen.getByRole('textbox',{name:'old',exact:true}),{target:{value:'tool scope'}});
    builderTestCommand.mockResolvedValue(workflowOpened);
    fireEvent.click(bottomRun());
    await waitFor(()=>expect(builderTestCommand).toHaveBeenLastCalledWith(expect.objectContaining({op:'start',toolkits:['core']})));
  }finally{catalog.mockRestore();}
});


test('a transient status-read failure keeps read-only polling without resending',async()=>{
  jest.useFakeTimers();
  try{
    const waiting={...completed,runs:completed.runs.map(run=>({...run,status:'waiting',output:null}))};
    builderTestCommand.mockResolvedValueOnce(opened).mockResolvedValueOnce(waiting)
      .mockRejectedValueOnce(Object.assign(new Error('temporary read race'),{code:'skeleton_interaction_invalid',status:409}))
      .mockResolvedValue(completed);
    render(<BuilderTestPanel active session={session} isDark={false}/>);
    await act(async()=>{await Promise.resolve();});
    fireEvent.change(composer(),{target:{value:'poll me'}});
    send();
    await act(async()=>{await Promise.resolve();});
    await act(async()=>{jest.advanceTimersByTime(700);});
    expect(screen.getByRole('alert')).toHaveTextContent('temporary read race');
    await act(async()=>{jest.advanceTimersByTime(1500);});
    expect(screen.getByText('reply')).toBeInTheDocument();
    expect(builderTestCommand.mock.calls.filter(([request])=>request.op==='start')).toHaveLength(1);
  }finally{jest.useRealTimers();}
});

const workflowSession=(name='old',type='string')=>({...session,resource_id:'workflow-demo',document:{...document,id:'workflow-demo',kind:'workflow',
  input_schema:{type:'object',properties:{[name]:{type}},required:[name],additionalProperties:false}}});
const workflowOpened={...opened,session:{...opened.session,resource_id:'workflow-demo',kind:'workflow'}};

test('changed Workflow parameters discard obsolete argument values before the next explicit test',async()=>{
  builderTestCommand.mockResolvedValue(workflowOpened);
  const before=workflowSession();
  const {rerender}=render(<BuilderTestPanel active session={before} isDark={false}/>);
  await waitFor(()=>expect(builderTestCommand).toHaveBeenCalledTimes(1));
  fireEvent.change(screen.getByRole('textbox',{name:'old',exact:true}),{target:{value:'obsolete'}});
  rerender(<BuilderTestPanel active session={{...workflowSession('fresh','integer'),edit_token:'edit-B'}} isDark={false}/>);
  fireEvent.change(screen.getByRole('textbox',{name:'fresh',exact:true}),{target:{value:'7'}});
  await waitFor(()=>runButtons().forEach(button=>expect(button).toBeEnabled()));
  fireEvent.click(bottomRun());
  await waitFor(()=>expect(builderTestCommand).toHaveBeenLastCalledWith(expect.objectContaining({op:'start',expected_edit_token:'edit-B',inputs:{fresh:7}})));
});

test('an invalid draft for a removed Workflow parameter cannot disable its replacement form',async()=>{
  builderTestCommand.mockResolvedValue(workflowOpened);
  const {rerender}=render(<BuilderTestPanel active session={workflowSession('old','integer')} isDark={false}/>);
  await waitFor(()=>expect(builderTestCommand).toHaveBeenCalledTimes(1));
  fireEvent.change(screen.getByRole('textbox',{name:'old',exact:true}),{target:{value:'invalid'}});
  runButtons().forEach(button=>expect(button).toBeDisabled());
  rerender(<BuilderTestPanel active session={{...workflowSession('fresh','integer'),edit_token:'edit-B'}} isDark={false}/>);
  fireEvent.change(screen.getByRole('textbox',{name:'fresh',exact:true}),{target:{value:'7'}});
  await waitFor(()=>runButtons().forEach(button=>expect(button).toBeEnabled()));
  expect(builderTestCommand.mock.calls.some(([request])=>request.op==='start')).toBe(false);
});

test('non-parameter graph edits preserve typed test arguments and do not dispatch',async()=>{
  builderTestCommand.mockResolvedValue(workflowOpened);
  const before=workflowSession();
  const {rerender}=render(<BuilderTestPanel active session={before} isDark={false}/>);
  await waitFor(()=>expect(builderTestCommand).toHaveBeenCalledTimes(1));
  fireEvent.change(screen.getByRole('textbox',{name:'old',exact:true}),{target:{value:'keep this'}});
  rerender(<BuilderTestPanel active session={{...before,edit_token:'edit-B',document:{...before.document,name:'Changed Code'}}} isDark={false}/>);
  expect(screen.getByRole('textbox',{name:'old',exact:true})).toHaveValue('keep this');
  expect(builderTestCommand.mock.calls.some(([request])=>['start','respond','resume','cancel'].includes(request.op))).toBe(false);
});

test('reordered signature keys preserve test arguments across a save response',async()=>{
  builderTestCommand.mockResolvedValue(workflowOpened);
  const before=workflowSession();
  const {rerender}=render(<BuilderTestPanel active session={before} isDark={false}/>);
  await waitFor(()=>expect(builderTestCommand).toHaveBeenCalledTimes(1));
  fireEvent.change(screen.getByRole('textbox',{name:'old',exact:true}),{target:{value:'keep this'}});
  rerender(<BuilderTestPanel active session={{...before,edit_token:'edit-B',document:{...before.document,input_schema:{additionalProperties:false,required:['old'],properties:{old:{type:'string'}},type:'object'}}}} isDark={false}/>);
  expect(screen.getByRole('textbox',{name:'old',exact:true})).toHaveValue('keep this');
});

test('a changed parameter interface leaves the admitted waiting run attached and sends no actor command',async()=>{
  const waiting={...workflowOpened,runs:[{...completed.runs[0],id:'builder-run-A',status:'waiting',inputs:{old:'frozen A'},output:null}]};
  builderTestCommand.mockResolvedValue(waiting);
  const {rerender}=render(<BuilderTestPanel active session={workflowSession()} isDark={false}/>);
  await screen.findByText('Waiting',{exact:true});
  rerender(<BuilderTestPanel active session={{...workflowSession('fresh','integer'),edit_token:'edit-B'}} isDark={false}/>);
  fireEvent.change(screen.getByRole('textbox',{name:'fresh',exact:true}),{target:{value:'7'}});
  expect(screen.getByTestId('test-turn-builder-run-A')).toHaveTextContent('Waiting');
  expect(waiting.runs[0].inputs).toEqual({old:'frozen A'});
  expect(builderTestCommand.mock.calls.some(([request])=>['start','respond','resume','cancel','new'].includes(request.op))).toBe(false);
});

test('a Workflow result is its End outputs as a Name / Value table, and a failure names the node it happened at',async()=>{
  const doc={...workflowSession().document,nodes:[{id:'start',type:'start',config:{execution:{outputs:[]}}},{id:'code',type:'code',label:'Summarize',config:{execution:{inputs:[],outputs:[]}}}]};
  const runs=[{...completed.runs[0],id:'builder-run-ok',inputs:{old:'x'},output:{summary:'short text',count:3}},
    {...completed.runs[0],id:'builder-run-bad',inputs:{old:'y'},status:'failed',output:null,error:{code:'code_failed',path:['document','nodes',1],message:'division by zero'}}];
  builderTestCommand.mockResolvedValue({...workflowOpened,runs});
  const onFix=jest.fn();
  render(<BuilderTestPanel active session={{...workflowSession(),document:doc}} isDark={false} onFix={onFix}/>);
  const failure=await screen.findByTestId('test-run-error');
  expect(failure).toHaveTextContent('Failed at “Summarize”');
  expect(failure).toHaveTextContent('division by zero');
  /* The node it failed at is marked on the canvas; the card has no buttons. */
  expect(screen.queryByRole('button',{name:'Go to node'})).toBeNull();
  /* The earlier, successful run is folded under the latest one. */
  fireEvent.click(screen.getByRole('button',{name:'Earlier runs'}));
  expect(screen.getByTestId('test-workflow-output-summary')).toHaveTextContent('short text');
  expect(screen.getByTestId('test-workflow-output-count')).toHaveTextContent('3');
});

const noModel={...document,nodes:[{id:'start',type:'start',config:{execution:{outputs:[]}}},
  {id:'agent',type:'agent',config:{execution:{inputs:[],outputs:[]},kernel_draft:{model:null,prompt:'p',max_iterations:null}}}]};
const noModelRefusal={ok:false,error:{code:'invalid_shape',path:['document','nodes',1,'config'],message:'Agent node requires execution and kernel configuration'}};

test('an Agent with no model waits for one to be picked in the composer, and sends nothing until then',async()=>{
  const models=jest.spyOn(api.unchain,'getModelCatalog').mockResolvedValue({activeModel:null,providers:{},modelCapabilities:{}});
  try{
    render(<BuilderTestPanel active isDark={false} session={{...session,document:noModel,preflight:noModelRefusal}}/>);
    expect(await screen.findByTestId('skeleton-preflight-state')).toHaveTextContent('“Agent” has no model of its own. Pick one below to test it.');
    fireEvent.change(composer(),{target:{value:'hello'}});
    send();
    expect(builderTestCommand.mock.calls.some(([request])=>request.op==='start')).toBe(false);
  }finally{models.mockRestore();}
});

test('an Agent with no model runs with the composer model, which is sent as its identity only',async()=>{
  const models=jest.spyOn(api.unchain,'getModelCatalog').mockResolvedValue({activeModel:'openai:gpt-test',providers:{openai:['gpt-test']},modelCapabilities:{}});
  try{
    render(<BuilderTestPanel active isDark={false} session={{...session,document:noModel,preflight:noModelRefusal}}/>);
    await waitFor(()=>expect(screen.getByTestId('skeleton-preflight-state')).toHaveTextContent('“Agent” has no model of its own, so this test uses the model picked below.'));
    fireEvent.change(composer(),{target:{value:'hello'}});
    builderTestCommand.mockResolvedValue(completed);
    send();
    await waitFor(()=>expect(builderTestCommand).toHaveBeenLastCalledWith(expect.objectContaining({op:'start',fallback_model:'openai:gpt-test',inputs:{message:'hello'}})));
  }finally{models.mockRestore();}
});

test('an Agent with its own model never sends the composer model',async()=>{
  const models=jest.spyOn(api.unchain,'getModelCatalog').mockResolvedValue({activeModel:'openai:gpt-test',providers:{openai:['gpt-test']},modelCapabilities:{}});
  const configured={...noModel,nodes:[noModel.nodes[0],{...noModel.nodes[1],config:{execution:{inputs:[],outputs:[]},
    kernel:{profile:{id:'anthropic:claude-test',provider:'anthropic',model:'claude-test'}}}}]};
  try{
    render(<BuilderTestPanel active isDark={false} session={{...session,document:configured,preflight:{ok:true}}}/>);
    await act(async()=>{await Promise.resolve();});
    fireEvent.change(composer(),{target:{value:'hello'}});
    builderTestCommand.mockResolvedValue(completed);
    send();
    await waitFor(()=>expect(builderTestCommand.mock.calls.some(([request])=>request.op==='start')).toBe(true));
    expect(builderTestCommand.mock.calls.find(([request])=>request.op==='start')[0]).not.toHaveProperty('fallback_model');
  }finally{models.mockRestore();}
});

test('any other refused check says which node to fix, blocks Run, and Go to node opens that node',async()=>{
  const onFix=jest.fn();
  const doc={...workflowSession().document,nodes:[{id:'start',type:'start',config:{execution:{outputs:[]}}},
    {id:'switch',type:'switch_case',label:'Route',config:{execution:{cases:[],inputs:[]}}}]};
  builderTestCommand.mockResolvedValue(workflowOpened);
  render(<BuilderTestPanel active isDark={false} onFix={onFix} session={{...workflowSession(),document:doc,preflight:{ok:false,
    error:{code:'invalid_shape',path:['document','nodes',1,'config','execution'],message:'execution config fields are invalid'}}}}/>);
  expect(await screen.findByTestId('skeleton-preflight-state')).toHaveTextContent('Can’t run yet: “Route” has no value to switch on.');
  fireEvent.change(screen.getByRole('textbox',{name:'old',exact:true}),{target:{value:'x'}});
  runButtons().forEach(button=>expect(button).toBeDisabled());
  fireEvent.click(screen.getByRole('button',{name:'Go to node'}));
  expect(onFix).toHaveBeenCalledWith('switch');
});

test('a request this PuPu refuses before sending says so in words and does not ask to look it up',async()=>{
  render(<BuilderTestPanel active session={session} isDark={false}/>);
  await waitFor(()=>expect(builderTestCommand).toHaveBeenCalledTimes(1));
  fireEvent.change(composer(),{target:{value:'hello'}});
  builderTestCommand.mockRejectedValueOnce(Object.assign(new Error('This version of PuPu does not accept that Test Run request'),{code:'builder_test_command_refused',status:400}));
  send();
  expect(await screen.findByTestId('test-run-request-problem')).toHaveTextContent('different versions, so the request was refused and nothing ran. Quit and reopen PuPu');
  expect(screen.getByTestId('skeleton-preflight-state')).not.toHaveTextContent('No answer came back');
  expect(screen.queryByRole('button',{name:'Refresh'})).toBeNull();
});

test('an unreadable reply asks to look before resending, and to restart a just-updated PuPu',async()=>{
  render(<BuilderTestPanel active session={session} isDark={false}/>);
  await waitFor(()=>expect(builderTestCommand).toHaveBeenCalledTimes(1));
  fireEvent.change(composer(),{target:{value:'hello'}});
  builderTestCommand.mockRejectedValueOnce(Object.assign(new Error('Invalid Builder test command or response'),{code:'builder_test_protocol_error'}));
  send();
  const line=await screen.findByRole('alert');
  expect(line).toHaveTextContent('No answer came back, so PuPu can’t tell whether this message was sent. Press Refresh');
  expect(line).toHaveTextContent('If you just updated PuPu, quit and reopen it first.');
  expect(screen.getByRole('button',{name:'Refresh'})).toBeInTheDocument();
});

test('a picked model the Agent runtime cannot use is said with its reason before Send, and nothing is sent',async()=>{
  const models=jest.spyOn(api.unchain,'getModelCatalog').mockResolvedValue({activeModel:'custom.kimi:kimi-k2.6',providers:{},modelCapabilities:{}});
  kernel_profiles.mockResolvedValue({ok:true,data:{profiles:[],unavailable:[{id:'custom.kimi:kimi-k2.6',reason:'output_limit_unknown'}]}});
  try{
    render(<BuilderTestPanel active isDark={false} session={{...session,document:noModel,preflight:noModelRefusal}}/>);
    await waitFor(()=>expect(screen.getByTestId('skeleton-preflight-state')).toHaveTextContent('“kimi-k2.6” can’t run an Agent test yet: its context window or maximum output isn’t set.'));
    fireEvent.change(composer(),{target:{value:'hello'}});
    send();
    expect(builderTestCommand.mock.calls.some(([request])=>request.op==='start')).toBe(false);
  }finally{models.mockRestore();}
});

test('a model refused at Send is explained in words, with no bare error code, and the typed message is kept',async()=>{
  const models=jest.spyOn(api.unchain,'getModelCatalog').mockResolvedValue({activeModel:'openai:gpt-gone',providers:{},modelCapabilities:{}});
  try{
    render(<BuilderTestPanel active isDark={false} session={{...session,document:noModel,preflight:noModelRefusal}}/>);
    await waitFor(()=>expect(builderTestCommand).toHaveBeenCalledTimes(1));
    await waitFor(()=>expect(screen.getByTestId('skeleton-preflight-state')).toHaveTextContent('uses the model picked below'));
    fireEvent.change(composer(),{target:{value:'hello'}});
    builderTestCommand.mockRejectedValueOnce(Object.assign(new Error('openai:gpt-gone cannot run an Agent test'),
      {code:'test_model_unavailable',status:409,path:['fallback_model','not_offered']}));
    send();
    const problem=await screen.findByTestId('test-run-request-problem');
    expect(problem).toHaveTextContent('“gpt-gone” can’t run an Agent test: the Agent runtime doesn’t know this model. Pick another model.');
    expect(problem).not.toHaveTextContent('test_model_unavailable');
    expect(composer()).toHaveValue('hello');
  }finally{models.mockRestore();}
});

test('a custom-provider model with no Memory Agent provider set is stopped before Send, with the reason', async()=>{
  const models=jest.spyOn(api.unchain,'getModelCatalog').mockResolvedValue({activeModel:'custom.kimi:kimi-k2.6',providers:{},modelCapabilities:{}});
  kernel_profiles.mockResolvedValue({ok:true,data:{profiles:[{id:'custom.kimi:kimi-k2.6'}],unavailable:[]}});
  try{
    render(<BuilderTestPanel active isDark={false} session={{...session,document:noModel,preflight:noModelRefusal}}/>);
    await waitFor(()=>expect(screen.getByTestId('skeleton-preflight-state')).toHaveTextContent('The Memory Agent can only use an OpenAI, Anthropic, Gemini or Ollama model'));
    fireEvent.change(composer(),{target:{value:'hello'}});
    send();
    expect(builderTestCommand.mock.calls.some(([request])=>request.op==='start')).toBe(false);
  }finally{models.mockRestore();}
});

test('a run that needed a workspace says so in words, with no bare code', async()=>{
  builderTestCommand.mockResolvedValue({...opened,runs:[{...completed.runs[0],status:'failed',output:null,
    error:{code:'workspace_unavailable',path:['toolkits','core'],message:'The test did not complete. Check the recorded run.'}}]});
  render(<BuilderTestPanel active session={session} isDark={false}/>);
  const card=await screen.findByText('This Agent uses file tools, which need a workspace. Pick one with the folder button below, or set a default workspace in Settings.');
  expect(card).toBeInTheDocument();
  expect(screen.queryByText(/workspace_unavailable/)).toBeNull();
});

test('while the last message waits for an approval, the composer says why Send does nothing', async()=>{
  builderTestCommand.mockResolvedValue({...opened,runs:[{...completed.runs[0],status:'running',output:null}]});
  render(<BuilderTestPanel active session={session} isDark={false}/>);
  expect(await screen.findByTestId('test-run-composer-hint')).toHaveTextContent('The last message is still running.');
});

test('Allow once is answered at once: the buttons go, the card says it continues, and a second click cannot send again', async()=>{
  const pendingRun={...completed.runs[0],status:'waiting',output:null,pending:{interaction_id:'approval-1',kind:'tool_approval',status:'awaiting_response',
    payload:{tool_name:'web_fetch'},subject:{},presentation:{trace_frame:null,tool_call:{confirmation_id:'approval-1',tool_display_name:'web_fetch',arguments:{url:'https://example.com'}}}}};
  builderTestCommand.mockResolvedValue({...opened,runs:[pendingRun]});
  render(<BuilderTestPanel active session={session} isDark={false}/>);
  const allow=await screen.findByRole('button',{name:'Allow once'});
  let settle; builderTestCommand.mockImplementationOnce(()=>new Promise(done=>{settle=done;}));
  fireEvent.click(allow);
  /* The chat's own confirmation: "Submitting..." the moment it is pressed. */
  expect(await screen.findByText('Submitting...')).toBeInTheDocument();
  expect(screen.queryByRole('button',{name:'Allow once'})).toBeNull();
  expect(screen.getByTestId('test-run-composer-hint')).toHaveTextContent('still running');
  expect(builderTestCommand.mock.calls.filter(([request])=>request.op==='respond')).toHaveLength(1);
  await act(async()=>settle({...opened,runs:[{...pendingRun,status:'running',pending:null}]}));
  expect(screen.queryByTestId('test-pending')).toBeNull();
});

test('an approval the runtime refuses for good stops offering its buttons and says so in words', async()=>{
  const pendingRun={...completed.runs[0],status:'waiting',output:null,pending:{interaction_id:'approval-2',kind:'tool_approval',status:'awaiting_response',
    payload:{tool_name:'web_fetch'},subject:{},presentation:{trace_frame:null,tool_call:{confirmation_id:'approval-2',tool_display_name:'web_fetch',arguments:{url:'https://example.com/b'}}}}};
  builderTestCommand.mockResolvedValue({...opened,runs:[pendingRun]});
  render(<BuilderTestPanel active session={session} isDark={false}/>);
  const allow=await screen.findByRole('button',{name:'Allow once'});
  /* Measured 2026-11-16: every click on this wait met the same refusal. */
  builderTestCommand.mockRejectedValueOnce(Object.assign(new Error('Skeleton approval no longer belongs to the current graph.'),
    {code:'skeleton_interaction_request_missing',status:409}));
  await act(async()=>{fireEvent.click(allow);});
  expect((await screen.findAllByText(/This approval could not be accepted/)).length).toBeGreaterThan(0);
  expect(screen.getByTestId('skeleton-preflight-state')).toHaveTextContent('Stop this run and send the message again.');
  expect(screen.queryByText(/Skeleton approval/)).toBeNull();
  expect(screen.queryByRole('button',{name:'Allow once'})).toBeNull();
  expect(builderTestCommand.mock.calls.filter(([request])=>request.op==='respond')).toHaveLength(1);
});

test('an Agent run that failed says one thing, in the chat error reply, and is Failed rather than unknown', async()=>{
  builderTestCommand.mockResolvedValue({...opened,runs:[{...completed.runs[0],status:'outcome_unknown',output:null,
    error:{code:'handler_error',path:['execution','nodes',1],message:'The recorded test failed.'}}]});
  render(<BuilderTestPanel active session={session} isDark={false}/>);
  expect(await screen.findByText(/The step stopped with an error before it could answer/)).toBeInTheDocument();
  expect(screen.queryByText('Outcome unknown')).toBeNull();
  expect(screen.queryByText(/The connection dropped/)).toBeNull();
  expect(screen.queryByText(/handler_error/)).toBeNull();
});


test('the latest run of the version on screen is handed to the canvas, node by node; an older save is not', async()=>{
  const ran={...completed.runs[0],graphs:[{id:'g',attempt_id:'builder-run-one',name:'Demo',status:'completed',nodes:[{id:'start',status:'succeeded'},{id:'agent',status:'failed'}]}]};
  const doc={...document,nodes:[{id:'start',type:'start'},{id:'agent',type:'agent'}]};
  builderTestCommand.mockResolvedValue({...opened,runs:[ran]});
  const onRunStates=jest.fn();
  const {rerender}=render(<BuilderTestPanel active session={{...session,document:doc}} isDark={false} onRunStates={onRunStates}/>);
  await waitFor(()=>expect(onRunStates).toHaveBeenLastCalledWith([{node_id:'start',state:'succeeded'},{node_id:'agent',state:'failed'}]));
  rerender(<BuilderTestPanel active session={{...session,document:doc,edit_token:'edit-B'}} isDark={false} onRunStates={onRunStates}/>);
  await waitFor(()=>expect(onRunStates).toHaveBeenLastCalledWith(null));
});

test('Start over is the chat new-chat glyph with a hint, and the panel has no eye button', async()=>{
  builderTestCommand.mockResolvedValue(completed);
  render(<BuilderTestPanel active session={session} isDark={false}/>);
  const button=await screen.findByTestId('test-run-start-over');
  expect(button).toHaveAttribute('aria-label','Start over');
  // eslint-disable-next-line testing-library/no-node-access
  fireEvent.mouseEnter(button.parentElement);
  expect(await screen.findByTestId('test-run-start-over-hint')).toHaveTextContent('Start over');
  expect(screen.queryByRole('button',{name:'Watch it running in chat'})).toBeNull();
  expect(screen.queryByTestId('test-run-corner-run')).toBeNull();
});

test('a Workflow has no conversation to start over: its corner is Run, then Stop, as at the foot',async()=>{
  builderTestCommand.mockResolvedValue(workflowOpened);
  render(<BuilderTestPanel active session={workflowSession()} isDark={false}/>);
  await waitFor(()=>expect(builderTestCommand).toHaveBeenCalledTimes(1));
  expect(screen.queryByTestId('test-run-start-over')).toBeNull();
  const [corner]=runButtons();
  expect(corner).toHaveAttribute('data-testid','test-run-corner-run');
  fireEvent.change(screen.getByRole('textbox',{name:'old',exact:true}),{target:{value:'from the corner'}});
  await waitFor(()=>expect(corner).toBeEnabled());
  builderTestCommand.mockResolvedValue({...workflowOpened,runs:[{...completed.runs[0],id:'builder-run-corner',status:'running',inputs:{old:'from the corner'},output:null}]});
  fireEvent.click(corner);
  await waitFor(()=>expect(builderTestCommand).toHaveBeenCalledWith(expect.objectContaining({op:'start',inputs:{old:'from the corner'}})));
  const stops=await screen.findAllByRole('button',{name:'Stop',exact:true});
  expect(stops).toHaveLength(2);
  expect(stops[0]).toHaveAttribute('data-testid','test-run-corner-run');
  expect(screen.getByTestId('test-run-reset-history')).toBeDisabled();
  expect(screen.queryAllByRole('button',{name:'Run',exact:true})).toHaveLength(0);
});

test.each([false,true])('Workflow history can be reset and tested again after its limit (oversized opening read: %s)',async oversized=>{
  const full={...workflowOpened,runs:Array.from({length:100},(_,index)=>({...completed.runs[0],id:`history-${index}`,inputs:{old:'previous'},output:{value:index}}))};
  const fresh={...workflowOpened,session:{...workflowOpened.session,id:'builder-test-fresh'},runs:[]};
  builderTestCommand.mockImplementation(async request=>{
    require('../../../../../../electron/main/services/unchain/builder_tests').checkBuilderTestCommand(request);
    if(request.op==='open'){
      if(oversized)throw {code:'test_result_too_large',message:'Start a new test conversation.',status:413};
      return full;
    }
    if(request.op==='new')return fresh;
    if(request.op==='start'){
      if(request.session_id!==fresh.session.id)throw {code:'test_session_full',status:409};
      return {...fresh,runs:[{...completed.runs[0],id:'after-reset',inputs:request.inputs,output:{value:'fresh result'}}]};
    }
    throw new Error(`Unexpected history command: ${request.op}`);
  });
  render(<BuilderTestPanel active session={workflowSession()} isDark={false}/>);
  fireEvent.click(await screen.findByTestId('test-run-reset-history'));
  await waitFor(()=>expect(builderTestCommand).toHaveBeenCalledWith({op:'new',resource_id:'workflow-demo',kind:'workflow'}));
  fireEvent.change(screen.getByRole('textbox',{name:'old',exact:true}),{target:{value:'after reset'}});
  await waitFor(()=>runButtons().forEach(button=>expect(button).toBeEnabled()));
  fireEvent.click(screen.getByTestId('test-run-corner-run'));
  await waitFor(()=>expect(builderTestCommand).toHaveBeenCalledWith(expect.objectContaining({op:'start',session_id:'builder-test-fresh',inputs:{old:'after reset'}})));
  expect(await screen.findByText('fresh result')).toBeInTheDocument();
});
