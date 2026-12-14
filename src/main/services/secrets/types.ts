/** Encrypts secret values at rest. */
export interface SecretCipher {
  /** False when the OS offers no keyring (some Linux setups); values are then stored as plain text. */
  isAvailable(): Promise<boolean>;
  /** Returns base64 ciphertext. */
  encrypt(plain: string): Promise<string>;
  decrypt(encoded: string): Promise<string>;
}
