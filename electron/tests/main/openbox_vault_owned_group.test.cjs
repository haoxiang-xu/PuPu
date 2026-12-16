const { createVaultSinkExecutor } = require('../../main/services/memory_vault/vault_sink_executor');
const childProcess = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const shellQuote = (value) => `'${value.replace(/'/g, `\'"\'"\'`)}'`;

const posixTest = process.platform === 'win32' ? test.skip : test;

posixTest.each([0, 7])('OpenBox shell exit %i reaps descendants holding its pipes before drain', async (exitCode) => {
  const python = process.env.PUPU_TEST_PYTHON;
  expect(typeof python).toBe('string');
  expect(path.isAbsolute(python || '')).toBe(true);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pupu-openbox-vault-test-'));
  const server = path.resolve(__dirname, '../../../unchain_runtime/server');
  const secret = 'synthetic-owned-group-secret';
  const childPidFile = path.join(dir, 'descendant-pid');
  let pid;
  const spawn = (...args) => {
    const child = childProcess.spawn(...args);
    pid = child.pid;
    return child;
  };
  const provider = createVaultSinkExecutor({
    command: python,
    args: ['-B', '-S', path.join(server, 'main.py'), '--vault-sink-worker'],
    environmentSource: { PATH: '/usr/bin:/bin', LANG: 'C' },
    cwd: server,
    dataDir: dir,
    spawn,
    timeoutMs: 10000,
  });
  const signal = new AbortController();
  let lease;
  let executionStarted = false;
  let primaryFailure;
  try {
    lease = await provider.prepare({ sinkKind: 'shell_secret_env', openbox: true, signal: signal.signal });
    executionStarted = true;
    const result = await lease.execute({
      intentId: 'pvi1_0123456789abcdef0123456789abcdef', interactionId: 'interaction-1',
      ownerChatId: 'chat-1', sessionId: 'session-1', attemptId: 'attempt-1',
      runId: 'run-1', callId: 'call-1', sinkKind: 'shell_secret_env',
      auditArguments: { action: 'run', command: `sleep 30 & printf '%s' "$!" > ${shellQuote(childPidFile)}; printf '%s' "$TOKEN"; printf '%08192d' 0; exit ${exitCode}`, cwd: dir, run_in_background: false, secret_fields: ['TOKEN'] },
      targetHash: 'a'.repeat(64), schemaFingerprint: '', secrets: [{ field: 'TOKEN', plaintext: secret }],
    });
    await lease.awaitDrained();
    expect(Number(fs.readFileSync(childPidFile, 'utf8'))).toBeGreaterThan(0);
    expect(result.result.returncode).toBe(exitCode);
    expect(result.result.stdout).toContain('[REDACTED]');
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(() => process.kill(-pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
  } catch (error) {
    primaryFailure = error;
    throw error;
  } finally {
    try {
      if (lease && !executionStarted) { lease.abort(); await lease.awaitDrained(); }
    } catch (error) {
      if (!primaryFailure) throw error;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}, 20000);

test('Windows rejects the OpenBox shell mode before spawning a worker', async () => {
  const spawn = jest.fn();
  const provider = createVaultSinkExecutor({ command: process.execPath, dataDir: os.tmpdir(), args: ['--vault-sink-worker'], platform: 'win32', spawn });
  await expect(provider.prepare({ sinkKind: 'shell_secret_env', openbox: true, signal: new AbortController().signal }))
    .rejects.toMatchObject({ code: 'vault_worker_unavailable' });
  expect(spawn).not.toHaveBeenCalled();
});
