const { boundedJson } = require('./bounded_json');
const unavailable = () => Object.assign(new Error('CLI process unavailable'), { code: 'OPENBOX_BUILDER_HOST_UNAVAILABLE' });
const actions = new Set(['start', 'poll', 'respond', 'question_respond', 'cancel']);
const toolActions = new Set(['claim', 'update', 'decision']);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

// Only Main's launcher supplies the verified ChildProcess, private bootstrap
// pipe and independently pinned closure. No renderer-supplied URL or bearer.
// Reconciliation never launches, reconnects or switches to a replacement child.
function createBuilderHostLease({ engine, child, bootstrap, hostSha256, components, bundleDigest, policyDigest,
  authorize, fetchImpl = globalThis.fetch }) {
  const endpoint = bootstrap?.endpoint;
  const match = typeof endpoint === 'string' && /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/.exec(endpoint);
  const token = bootstrap?.token;
  const roles = engine === 'claude' ? ['adapter', 'cli'] : ['adapter', 'cli', 'helper', 'runtime'];
  if (!['claude', 'codex'].includes(engine) || !match || Number(match[1]) > 65535 || !digest(token)
    || Object.keys(bootstrap).sort().join(',') !== 'endpoint,token'
    || ![hostSha256, bundleDigest, policyDigest].every(digest) || typeof authorize !== 'function'
    || !Number.isSafeInteger(child?.pid) || child.pid <= 0 || typeof child.once !== 'function'
    || !components || Object.keys(components).sort().join(',') !== roles.join(',')
    || !roles.every(role => digest(components[role]))) throw unavailable();
  const pins = { ...components };
  const pid = child.pid;
  const lifetime = new AbortController();
  const revoke = () => lifetime.abort();
  child.once('exit', revoke);
  child.once('error', revoke);
  const live = () => child.pid === pid && child.exitCode === null && child.signalCode === null
    && !child.killed && !lifetime.signal.aborted;
  const post = async (action, body) => {
    if (!live()) throw unavailable();
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(action === 'start' ? 120000 : 10000)]);
    const response = await fetchImpl('http://127.0.0.1:' + match[1] + '/v1/offline/' + action, {
      redirect: 'error', method: 'POST', signal, headers: {
        'content-type': 'application/json', authorization: 'Bearer ' + token,
      }, body: JSON.stringify(body),
    });
    if (!response.ok) {
      if (action === 'start' && response.status === 400) {
        let value;
        try { value = await boundedJson({ headers:response.headers, body:response.body, ok:true }, 4096); } catch (_) { /* ambiguous response */ }
        if (live() && value && typeof value === 'object' && !Array.isArray(value)
          && Object.keys(value).join(',') === 'error'
          && ['OPENBOX_AUTH_REQUIRED', 'OPENBOX_AUTH_STATUS_UNAVAILABLE', 'OPENBOX_MODEL_UNAVAILABLE', 'OPENBOX_EFFORT_UNAVAILABLE', 'OPENBOX_MODE_UNAVAILABLE', 'OPENBOX_TOOL_SELECTION_UNAVAILABLE', 'OPENBOX_TOOL_SESSION_RESTART_REQUIRED', 'OPENBOX_CANCELLED_BEFORE_DISPATCH'].includes(value.error)) throw new Error(value.error);
        throw unavailable();
      }
      await response.body?.cancel();
      throw unavailable();
    }
    const result = await boundedJson(response, action === 'poll' ? 8388608 : 1024 * 1024);
    if (!live()) throw unavailable();
    return result;
  };
  const bound = run => live() && run.engine === engine && run.bundle_digest === bundleDigest
    && run.policy_digest === policyDigest;
  return Object.freeze({
    engine, revoke,
    async allowsBuilderStart(run, body) {
      if (!bound(run) || body.chat_id !== run.chat_id || body.run_id !== run.run_id
        || body.tool_binding?.scope_digest !== run.scope_digest || await authorize(run, body) !== true) return false;
      const capabilities = await post('capabilities', {});
      return capabilities?.schema === 'openbox.offline.capabilities.v1'
        && Object.keys(capabilities).sort().join(',') === 'pupu_tools_cancel,pupu_tools_cold_resume,pupu_tools_multiturn,schema'
        && capabilities.pupu_tools_multiturn === true && capabilities.pupu_tools_cancel === 1
        && [0, 1].includes(capabilities.pupu_tools_cold_resume);
    },
    matchesRuntime(identity, run) {
      // The H4 parser has already verified role uniqueness, ACP version,
      // launch classifications, adapter identity and capability field types.
      return bound(run) && identity.engine === engine && identity.host.sha256 === hostSha256
        && identity.components.length === roles.length
        && identity.components.every(component => pins[component.role] === component.sha256);
    },
    readQuestionCapabilities: () => post('question_capabilities', {}),
    readCapabilities: () => post('capabilities', {}),
    readMediaCapabilities: () => post('media_capabilities', {}),
    readRuntime: body => post('runtime', body),
    request(action, body) {
      if (!actions.has(action)) throw unavailable();
      return post(action, body);
    },
    executorRequest(action, body) {
      if (!toolActions.has(action)) throw unavailable();
      return post('tools/' + action, body);
    },
  });
}

module.exports = { createBuilderHostLease };
