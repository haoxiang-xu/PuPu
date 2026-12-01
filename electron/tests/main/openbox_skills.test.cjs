const { createHash } = require('node:crypto');
const { createOfflineSkills } = require('../../main/services/openbox/skills');

const identity = { source: 'skillpack', source_id: 'skillpack.qa', name: 'read-only' };
const inventory_revision = 'sha256:' + '1'.repeat(64);
const skill_revision = 'sha256:' + '2'.repeat(64);
const choice = { identity, inventory_revision, skill_revision };
const body = 'Read-only instructions';
const snapshot = {
  schema: 'openbox.skill.snapshot.v1', ...choice, body,
  body_sha256: createHash('sha256').update(body).digest('hex'),
};

describe('offline skill preparation and dispatch', () => {
  const create = (skillEnabled = true) => {
    const host = { enabled: true, skillEnabled, request: jest.fn().mockResolvedValue({ run_id: 'test' }) };
    const unchain = {
      getMisoSkillInventoryPayload: jest.fn().mockResolvedValue({
        schema: 'pupu.skill_inventory.v1', revision: inventory_revision,
        skills: [{ ...identity, user_invocable: true }],
      }),
      runMisoSkeletonResourceCommand: jest.fn().mockResolvedValue({
        schema: 'pupu.skeleton_skill_preview.v1', identity, body, revision: skill_revision,
      }),
      openboxPrepareSkill: jest.fn().mockResolvedValue(snapshot),
    };
    return { host, unchain, service: createOfflineSkills({ host, unchain }) };
  };

  test('only revision metadata returns to the renderer', async () => {
    const { service, unchain } = create();
    await expect(service.preview({ identity, inventory_revision })).resolves.toEqual(choice);
    expect(unchain.getMisoSkillInventoryPayload).toHaveBeenCalledWith({ workspaceRoot: '', includeUserDirs: false, toolkits: [] });
  });

  test('dispatches the trusted sidecar snapshot separate from the raw text', async () => {
    const { service, unchain, host } = create();
    await service.request('start', { text: 'original text', skill_choice: choice }, 'claude');
    expect(unchain.openboxPrepareSkill).toHaveBeenCalledWith({ schema: 'openbox.skill.prepare.v1', ...choice });
    const { schema, ...prepared } = snapshot;
    expect(host.request).toHaveBeenCalledWith('start', { text: 'original text', skill_snapshot: prepared }, 'claude');
    expect(host.request.mock.calls[0][1]).not.toHaveProperty('tool_id');
  });

  test('rejects a raw renderer snapshot or disabled choice before invoking the Host', async () => {
    const { service, unchain, host } = create(false);
    await expect(service.request('start', { skill_snapshot: snapshot }, 'codex')).rejects.toThrow('OPENBOX_SKILL_UNAVAILABLE');
    await expect(service.request('start', { skill_choice: choice }, 'codex')).rejects.toThrow('OPENBOX_SKILL_UNAVAILABLE');
    expect(unchain.openboxPrepareSkill).not.toHaveBeenCalled();
    expect(host.request).not.toHaveBeenCalled();
    await expect(service.request('start', { text: 'ordinary' }, 'codex')).resolves.toEqual({ run_id: 'test' });
  });

  test('stale and forged bodies fail before dispatch', async () => {
    const { service, unchain, host } = create();
    unchain.openboxPrepareSkill.mockRejectedValueOnce(Object.assign(new Error('changed'), { code: 'skill_stale' }));
    await expect(service.request('start', { skill_choice: choice }, 'codex')).rejects.toThrow('OPENBOX_SKILL_STALE');
    unchain.openboxPrepareSkill.mockResolvedValueOnce({ ...snapshot, body: 'forged body' });
    await expect(service.request('start', { skill_choice: choice }, 'codex')).rejects.toThrow('OPENBOX_SKILL_UNAVAILABLE');
    expect(host.request).not.toHaveBeenCalled();
  });
});
