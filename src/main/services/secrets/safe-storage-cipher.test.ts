import { describe, expect, it, vi } from 'vitest';
import { SafeStorageCipher } from './safe-storage-cipher';

// A reversible stand-in for Electron's safeStorage (the OS keyring is not available in tests).
vi.mock('electron', () => ({
  safeStorage: {
    isAsyncEncryptionAvailable: () => Promise.resolve(true),
    encryptStringAsync: (plain: string) => Promise.resolve(Buffer.from(`sealed:${plain}`)),
    decryptStringAsync: (buffer: Buffer) =>
      Promise.resolve({
        result: buffer.toString().replace(/^sealed:/, ''),
        shouldReEncrypt: false,
      }),
  },
}));

describe('SafeStorageCipher', () => {
  const cipher = new SafeStorageCipher();

  it('reports keyring availability', async () => {
    expect(await cipher.isAvailable()).toBe(true);
  });

  it('encrypts to base64 and decrypts back', async () => {
    const encoded = await cipher.encrypt('p@ss');
    expect(encoded).toBe(Buffer.from('sealed:p@ss').toString('base64'));
    expect(await cipher.decrypt(encoded)).toBe('p@ss');
  });
});
