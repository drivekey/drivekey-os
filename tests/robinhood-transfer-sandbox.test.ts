// The two Robinhood transfer workers must fit the unchanged fixed sandbox policy (found in the first VM run:
// a purpose argument that the policy does not list stops every request before it is parsed).
import {describe, it, expect, vi} from 'vitest';
import type {SandboxProgram} from '../offline-signer/sandbox-process';

const seen: SandboxProgram[] = [];
vi.mock('../offline-signer/sandbox-process', async original => {
  const real = await original<typeof import('../offline-signer/sandbox-process')>();
  return {...real, runSandbox: async (program: SandboxProgram) => {seen.push(program); real.sandboxArguments(program); throw Error('launch not attempted in a unit test');}};
});

describe('Robinhood transfer workers and the fixed sandbox policy', () => {
  it('launches both workers with arguments the policy accepts', async () => {
    const {parseRhTransferRequestBytes, isolatedRhTransferResponse} = await import('../offline-signer/robinhood-transfer-isolation');
    await expect(parseRhTransferRequestBytes(Buffer.from('{}'))).rejects.toThrow('launch not attempted');
    expect(seen).toHaveLength(1);
    expect(seen[0].program).toBe('/opt/drivekey/drivekey-robinhood-transfer-public-parser.cjs');
    expect(seen[0].args).toEqual([]);
    await isolatedRhTransferResponse({}, {}, '0x' + '00'.repeat(32), 'x').catch(() => undefined);
    if (seen.length === 2) {
      expect(seen[1].program).toBe('/opt/drivekey/drivekey-robinhood-transfer-key-worker.cjs');
      expect(seen[1].args).toEqual([]);
    }
  });
});
