import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonFileStorage } from '../../src/main/services/storage/json-file-storage';
import { FakeCipher } from '../support/fakes';
import { InMemoryStorage } from '../support/in-memory-storage';
import { describeStorageContract } from '../support/storage-contract';

describeStorageContract('JsonFileStorage', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hubble-contract-'));
  return {
    provider: new JsonFileStorage(join(dir, 'data'), new FakeCipher()),
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
});

describeStorageContract('InMemoryStorage', () =>
  Promise.resolve({ provider: new InMemoryStorage() }),
);
