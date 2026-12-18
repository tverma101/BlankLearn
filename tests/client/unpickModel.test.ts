import { describe, expect, it } from 'vitest';
import { newConnection, resolveChoice, unpickModel, updateConnection } from '../../src/client/ai/connections';

describe('Unpicking the active AI model', () => {
  const server = { ...newConnection('custom', []), picked: ['slow', 'fast', 'old'], defaultModel: 'old' };
  const active = { connectionId: server.id, model: 'old' };
  const ai = { connections: [newConnection('openai', []), server], active };

  it('moves new chats to the same server’s next default and preserves explicit chat choices', () => {
    const next = updateConnection(ai, server.id, (c) => unpickModel(c, 'old'));
    expect(next.active).toEqual({ connectionId: server.id, model: 'slow' });
    expect(resolveChoice(next)?.model).toBe('slow');
    expect(resolveChoice({ ...next, active })?.model).toBe('slow');
    expect(resolveChoice(next, active)?.model).toBe('old');
  });

  it('keeps an unrelated active pick and refuses to remove the last pick', () => {
    const other = { connectionId: server.id, model: 'fast' };
    expect(updateConnection({ ...ai, active: other }, server.id, (c) => unpickModel(c, 'old')).active).toEqual(other);
    const single = { ...server, picked: ['old'] };
    expect(updateConnection({ connections: [single], active }, server.id, (c) => unpickModel(c, 'old')).active).toEqual(active);
  });
});
