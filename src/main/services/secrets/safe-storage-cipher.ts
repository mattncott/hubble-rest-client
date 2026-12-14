import { safeStorage } from 'electron';
import type { SecretCipher } from './types';

/** `SecretCipher` backed by Electron `safeStorage` (DPAPI on Windows, libsecret/kwallet on Linux). */
export class SafeStorageCipher implements SecretCipher {
  isAvailable(): Promise<boolean> {
    return safeStorage.isAsyncEncryptionAvailable();
  }

  async encrypt(plain: string): Promise<string> {
    return (await safeStorage.encryptStringAsync(plain)).toString('base64');
  }

  async decrypt(encoded: string): Promise<string> {
    return (await safeStorage.decryptStringAsync(Buffer.from(encoded, 'base64'))).result;
  }
}
