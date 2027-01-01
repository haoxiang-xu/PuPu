import { cliProviderAction, readCliProviders, refreshCliProviders, cliModelGroups } from './cli_providers';

const attempt = '12345678-1234-4234-8234-123456789abc';
const catalog = state => ({ available:true, engines:['codex','claude'].map(engine => ({ engine,state })) });
const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); delete window.unchainAPI; });

test.each(['codex','claude'])('finishes %s sign-in without Refresh and keeps the original attempt', async engine => {
  let polls = 0;
  const manage = jest.fn(async input => {
    if (input.op === 'catalog') return catalog('sign_in');
    if (input.op === 'login') return { state:'connecting',attempt_id:attempt };
    if (input.op === 'login_status') return ++polls === 1 ? { state:'connecting' }
      : { state:'ready',auth:'authenticated',model_options:[{id:'native/model',name:'Native model'}] };
    throw Error('unexpected operation');
  });
  window.unchainAPI = { builderCliManage:manage };
  await refreshCliProviders();
  const result = cliProviderAction(engine,'login');
  await flush();
  expect(readCliProviders().engines.find(row => row.engine === engine).state).toBe('connecting');
  jest.advanceTimersByTime(800); await flush();
  jest.advanceTimersByTime(800); await flush();
  expect((await result).state).toBe('ready');
  expect(manage.mock.calls.filter(([input]) => input.op === 'login_status').map(([input])=>input))
    .toEqual([1,2].map(()=>({op:'login_status',engine,attempt_id:attempt})));
  expect(manage.mock.calls.some(([input]) => input.op === 'inspect')).toBe(false);
  expect(cliModelGroups(readCliProviders()).find(group => group.group_key === 'cli:'+engine).options)
    .toEqual([{value:`openbox-model:${engine}:native%2Fmodel`,label:'Native model',trigger_label:'Native model'}]);
});

test.each(['cancelled','login_failed','timed_out'])('shows %s as its own final sign-in state', async state => {
  window.unchainAPI = { builderCliManage:jest.fn(async ({op}) => op === 'catalog' ? catalog('sign_in')
    : op === 'login' ? {state:'connecting',attempt_id:attempt} : {state}) };
  await refreshCliProviders();
  const result = cliProviderAction('claude','login'); await flush();
  jest.advanceTimersByTime(800); await flush();
  expect((await result).state).toBe(state);
  expect(readCliProviders().engines.find(row => row.engine === 'claude').state).toBe(state);
});

test('rejects incomplete provider status and a foreign login attempt shape', async () => {
  window.unchainAPI = {builderCliManage:jest.fn(async ()=>({available:true,engines:[{engine:'codex',state:'ready'}]}))};
  await refreshCliProviders();
  expect(readCliProviders()).toEqual({available:false,engines:[]});
  window.unchainAPI.builderCliManage.mockResolvedValue(catalog('sign_in'));
  await refreshCliProviders();
  window.unchainAPI.builderCliManage.mockResolvedValue({state:'connecting',attempt_id:'foreign'});
  await expect(cliProviderAction('codex','login')).rejects.toThrow('Invalid login attempt');
  expect(readCliProviders().engines[0].state).toBe('failed');
});
