const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
jest.mock('../../main/services/openbox/claude_keychain', () => ({ prepareClaudeKeychain: jest.fn(async () => {}) }));
const { createOfficialTerminal } = require('../../main/services/openbox/official_terminal');

describe('official CLI effort metadata', () => {
  let root;
  beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'pupu-effort-test-')); });
  afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });
  test('forwards native model and retains only matching discovered options', async () => {
    const value = { auth: 'authenticated', metadata_status: 'available', current_model: 'native', inspected_model: 'native', model_options: [{ id: 'native', name: 'Native' }], reasoning_option: { id: 'effort', current_value: 'high', options: [{ value: 'high', name: 'High' }] } };
    const execute = jest.fn(async () => ({ stdout: JSON.stringify(value) }));
    const terminal = createOfficialTerminal({ profileDir: root, resources: '/resources', openPath: jest.fn(), execute });
    expect(await terminal.inspect('claude', '/assets', 'native')).toEqual(value);
    expect(execute.mock.calls[0][1]).toEqual(['--official-acp', 'claude', expect.any(String), '/assets', '-', 'native']);
    value.inspected_model = 'other';
    expect((await terminal.inspect('claude', '/assets', 'native')).reasoning_option).toBeNull();
    value.reasoning_option.options.push({ value: 'high', name: 'Duplicate' });
    await expect(terminal.inspect('claude', '/assets', 'native')).rejects.toThrow('Invalid CLI reasoning discovery');
  });
});
