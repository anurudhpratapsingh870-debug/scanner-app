import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeVaultVerifier,
  createVaultVerifier,
  decryptVaultPayload,
  encryptVaultPayload,
} from './vaultCrypto';

test('AES-256-GCM vault encrypts and decrypts payloads accurately', async () => {
  const secretDoc = JSON.stringify({ title: 'Passport_2026.pdf', ssn: 'redacted-test' });
  const encrypted = await encryptVaultPayload(secretDoc, '9842-alpha');

  assert.equal(encrypted.algorithm, 'AES-GCM');
  assert.ok(!encrypted.ciphertext.includes('Passport_2026'));

  const decrypted = await decryptVaultPayload(encrypted, '9842-alpha');
  assert.equal(decrypted, secretDoc);

  await assert.rejects(() => decryptVaultPayload(encrypted, 'wrong-pin'), /Invalid vault passphrase/);
});

test('createVaultVerifier validates matching passphrases deterministically', async () => {
  const { salt, verifier } = await createVaultVerifier('my-vault-pin');
  const okCheck = await computeVaultVerifier('my-vault-pin', salt);
  const badCheck = await computeVaultVerifier('other-pin', salt);
  assert.equal(okCheck, verifier);
  assert.notEqual(badCheck, verifier);
});
