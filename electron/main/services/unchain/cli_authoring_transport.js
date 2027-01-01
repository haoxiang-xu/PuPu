// v3 authoring travels through the existing restricted Skeleton IPC. Its
// extra fields describe the saved Agent revision, never the compiled graph.
const { createHash } = require('node:crypto');
const { buildManagedCodeRequest, validateManagedCodeReply } = require('./managed_code_transport');

const EDIT = 'pupu.skeleton-edit.v3';
const RESOURCE = 'pupu.skeleton-resource.v3';
const V3 = '/skeleton_resources/v3';
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
const REFERENCE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const MAX_REQUEST_BYTES = 41943040;
const REQUIRED = ['schema', 'engine', 'platform', 'host_contract'];
const OPTIONAL = ['credential_ref', 'workspace_ref'];
const MODEL_OPTIONAL = ['model_id', 'reasoning_effort'];

const isCliAuthoringAction = action => action === 'author_get' || action === 'author_save';
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const data = (value, key) => own(Object.getOwnPropertyDescriptor(value, key) || {}, 'value');
const fail = () => { throw Object.assign(new Error('Invalid Builder authoring protocol'), {
  code: 'managed_source_protocol_error', path: [], status: null,
}); };

function closed(value, keys) {
  if (!record(value) || Reflect.ownKeys(value).length !== keys.length || keys.some(key => !data(value, key))) fail();
}

function checkRequirement(value, kind) {
  if (value === null) return value;
  const modelChoice = value?.schema === 'pupu.builder-cli-harness.v2';
  const optional = modelChoice ? [...OPTIONAL, ...MODEL_OPTIONAL] : OPTIONAL;
  if (kind !== 'agent' || !record(value) || REQUIRED.some(key => !data(value, key))
    || Reflect.ownKeys(value).some(key => !REQUIRED.includes(key) && !optional.includes(key))
    || !['pupu.builder-cli-harness.v1','pupu.builder-cli-harness.v2'].includes(value.schema) || !['codex', 'claude'].includes(value.engine)
    || value.platform !== 'darwin-arm64' || value.host_contract !== 'openbox.offline.capabilities.v1') fail();

  const result = Object.fromEntries(REQUIRED.map(key => [key, value[key]]));
  for (const key of OPTIONAL) {
    if (!own(value, key)) continue;
    if (!data(value, key) || typeof value[key] !== 'string' || !REFERENCE.test(value[key])) fail();
    result[key] = value[key];
  }
  if (modelChoice) {
    if (!own(value, 'model_id')) fail();
    for (const key of MODEL_OPTIONAL) {
      if (!own(value, key)) continue;
      if (!data(value, key) || typeof value[key] !== 'string' || !value[key].length
        || !value[key].isWellFormed() || value[key].includes('\x00') || Buffer.byteLength(value[key]) > 256) fail();
      result[key] = value[key];
    }
  }
  return result;
}

function checkDocument(document) {
  if (!record(document) || typeof document.id !== 'string' || !ID.test(document.id)
    || !['agent', 'workflow'].includes(document.kind) || own(document, 'cli_harness')) fail();
  return document.id;
}

function buildCliAuthoringRequest(action, payload) {
  if (action === 'author_get') {
    closed(payload, ['resource_id']);
    if (typeof payload.resource_id !== 'string' || !ID.test(payload.resource_id)) fail();
    return { method: 'GET', path: V3 + '/' + encodeURIComponent(payload.resource_id), id: payload.resource_id };
  }
  if (action !== 'author_save') fail();
  closed(payload, ['schema', 'document', 'expected_edit_token', 'managed_sources', 'cli_harness']);
  if (payload.schema !== EDIT) fail();
  const { document, expected_edit_token, managed_sources } = payload;
  const id = checkDocument(document);
  if (expected_edit_token !== null && (typeof expected_edit_token !== 'string' || !expected_edit_token
    || expected_edit_token.length > 256 || expected_edit_token !== expected_edit_token.trim()
    || expected_edit_token.includes('\x00'))) fail();
  const requirement = checkRequirement(payload.cli_harness, document.kind);
  const { body: graph } = buildManagedCodeRequest('code_save', {
    schema: 'pupu.skeleton-edit.v2', document, expected_edit_token, managed_sources,
  });
  const body = JSON.stringify({ ...graph, schema: EDIT, cli_harness: requirement });
  if (Buffer.byteLength(body) > MAX_REQUEST_BYTES) fail();
  return { method: 'POST', path: V3, id, body, requirement };
}

function validateCliAuthoringReply(request, value) {
  closed(value, ['schema', 'resource', 'sources_manifest', 'contents', 'content_digest', 'cli_harness', 'authoring_digest']);
  if (value.schema !== RESOURCE || typeof value.authoring_digest !== 'string' || !DIGEST.test(value.authoring_digest)) fail();
  const { resource, sources_manifest, contents, content_digest, authoring_digest } = value;
  validateManagedCodeReply('code_get', {
    schema: 'pupu.skeleton-resource.v2', resource, sources_manifest, contents, content_digest,
  });
  if (resource.id !== request.id || checkDocument(resource.document) !== request.id
    || resource.kind !== resource.document.kind) fail();
  const requirement = checkRequirement(value.cli_harness, resource.kind);
  if (requirement === null) {
    if (authoring_digest !== content_digest) fail();
  } else {
    // The authoring input contains only ASCII keys and string values. The
    // producer's compact sorted JSON has the same representation in JS.
    const sortedRequirement = Object.fromEntries(Object.keys(requirement).sort().map(key => [key, requirement[key]]));
    const canonical = JSON.stringify({ cli_harness: sortedRequirement, content_digest, schema: 'pupu.skeleton-authoring.v1' });
    if (createHash('sha256').update(canonical).digest('hex') !== authoring_digest
      || !/^edit-[1-9][0-9]*-[a-f0-9]{24}$/.test(resource.edit_token)
      || !resource.edit_token.endsWith('-' + authoring_digest.slice(0, 24))) fail();
  }
  if (request.method === 'POST' && JSON.stringify(request.requirement) !== JSON.stringify(requirement)) fail();
  return value;
}

async function runCliAuthoringCommand(action, payload, { baseUrl, authToken, fetchImpl, readResponse }) {
  const { method, path, body, ...identity } = buildCliAuthoringRequest(action, payload);
  const headers = authToken ? { 'x-unchain-auth': authToken } : {};
  const handshake = await fetchImpl(baseUrl + '/skeleton_resources/v2/capabilities', { method: 'GET', headers });
  validateManagedCodeReply('code_capabilities', await readResponse(handshake));
  const options = body ? { method, headers: { ...headers, 'Content-Type': 'application/json' }, body } : { method, headers };
  return validateCliAuthoringReply({ method, ...identity }, await readResponse(await fetchImpl(baseUrl + path, options)));
}

module.exports = { buildCliAuthoringRequest, isCliAuthoringAction, runCliAuthoringCommand, validateCliAuthoringReply };
