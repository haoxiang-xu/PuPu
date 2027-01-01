const { startClaudeBuilderTurn } = require('../../main/services/openbox/claude_builder_admission');

const schema = 'openbox.offline.question-capabilities.v1';
const supported = { schema, supported: true };
const payload = { chat_id: 'builder-chat', run_id: 'original-run' };
const unavailable = 'OPENBOX_QUESTION_UNAVAILABLE';

function host(reply = supported) {
  return {
    engine: 'claude',
    readQuestionCapabilities: jest.fn().mockResolvedValue(reply),
    request: jest.fn().mockResolvedValue({ status: 'running' }),
  };
}

test('checks the actual selected Host before making one Start on that same connection', async () => {
  const selected = host();
  const selectVerifiedHost = jest.fn().mockResolvedValue(selected);
  await expect(startClaudeBuilderTurn({ selectVerifiedHost, payload })).resolves.toEqual({ status: 'running' });
  expect(selectVerifiedHost).toHaveBeenCalledTimes(1);
  expect(selectVerifiedHost).toHaveBeenCalledWith('claude');
  expect(selected.readQuestionCapabilities).toHaveBeenCalledTimes(1);
  expect(selected.request).toHaveBeenCalledTimes(1);
  expect(selected.request).toHaveBeenCalledWith('start', payload);
  expect(selected.readQuestionCapabilities.mock.invocationCallOrder[0]).toBeLessThan(selected.request.mock.invocationCallOrder[0]);
});

test.each([
  ['absent reply', null],
  ['wrong schema', { schema: 'openbox.offline.question-capabilities.v2', supported: true }],
  ['missing supported', { schema }],
  ['unsupported', { schema, supported: false }],
  ['string true', { schema, supported: 'true' }],
  ['number true', { schema, supported: 1 }],
  ['boolean only', true],
  ['array', [supported]],
  ['extra field', { ...supported, ignored: true }],
])('refuses %s and never calls Host Start', async (_, reply) => {
  const selected = host(reply);
  await expect(startClaudeBuilderTurn({ selectVerifiedHost: async () => selected, payload }))
    .rejects.toMatchObject({ code: unavailable, status: 409 });
  expect(selected.readQuestionCapabilities).toHaveBeenCalledTimes(1);
  expect(selected.request).not.toHaveBeenCalled();
});

test('has no Start on a missing or different engine connection', async () => {
  const codex = { ...host(), engine: 'codex' };
  const missing = { ...host(), readQuestionCapabilities: undefined };
  for (const selected of [null, codex, missing]) {
    await expect(startClaudeBuilderTurn({ selectVerifiedHost: async () => selected, payload }))
      .rejects.toMatchObject({ code: unavailable });
  }
  expect(codex.readQuestionCapabilities).not.toHaveBeenCalled();
  expect(codex.request).not.toHaveBeenCalled();
  expect(missing.request).not.toHaveBeenCalled();
});

test('a probe that reports unavailable or loses the connection never starts the run', async () => {
  const selected = host();
  selected.readQuestionCapabilities.mockRejectedValue(new Error('private connection details'));
  await expect(startClaudeBuilderTurn({ selectVerifiedHost: async () => selected, payload }))
    .rejects.toMatchObject({ code: unavailable, message: 'Claude Code questions are unavailable on the selected Host.' });
  expect(selected.request).not.toHaveBeenCalled();
});

test('does not reuse success on a different verified Host', async () => {
  const first = host();
  const second = host({ schema, supported: false });
  const selectVerifiedHost = jest.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
  await startClaudeBuilderTurn({ selectVerifiedHost, payload });
  await expect(startClaudeBuilderTurn({ selectVerifiedHost, payload })).rejects.toMatchObject({ code: unavailable });
  expect(first.request).toHaveBeenCalledTimes(1);
  expect(second.readQuestionCapabilities).toHaveBeenCalledTimes(1);
  expect(second.request).not.toHaveBeenCalled();
});

test('asset selection failure and a later Start transport error keep their own outcomes', async () => {
  const wrongAsset = Object.assign(new Error('wrong selected assets'), { code: 'OPENBOX_RELEASE_ASSET_INVALID' });
  await expect(startClaudeBuilderTurn({ selectVerifiedHost: async () => { throw wrongAsset; }, payload })).rejects.toBe(wrongAsset);
  const selected = host();
  const lostStart = new Error('Start reply lost');
  selected.request.mockRejectedValue(lostStart);
  const selectVerifiedHost = jest.fn().mockResolvedValue(selected);
  await expect(startClaudeBuilderTurn({ selectVerifiedHost, payload })).rejects.toBe(lostStart);
  expect(selectVerifiedHost).toHaveBeenCalledTimes(1);
  expect(selected.request).toHaveBeenCalledTimes(1);
});
