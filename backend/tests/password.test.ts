import { describe, expect, it } from 'vitest';
import { DUMMY_PASSWORD_HASH, hashPassword, verifyPassword } from '../src/utils/password';

describe('Password Hashing', () => {
  it('hashes and verifies a password with scrypt', async () => {
    const hash = await hashPassword('CorrectHorseBattery42');

    expect(hash).toMatch(/^scrypt\$\d+\$\d+\$\d+\$[0-9a-f]+\$[0-9a-f]+$/);
    expect(hash).not.toContain('CorrectHorseBattery42');
    await expect(verifyPassword('CorrectHorseBattery42', hash)).resolves.toBe(true);
  });

  it('produces a unique salt for every hash', async () => {
    const first = await hashPassword('CorrectHorseBattery42');
    const second = await hashPassword('CorrectHorseBattery42');

    expect(first).not.toBe(second);
    await expect(verifyPassword('CorrectHorseBattery42', second)).resolves.toBe(true);
  });

  it('rejects an incorrect password', async () => {
    const hash = await hashPassword('CorrectHorseBattery42');
    await expect(verifyPassword('WrongPassword999', hash)).resolves.toBe(false);
  });

  it('rejects malformed stored hashes without throwing', async () => {
    await expect(verifyPassword('anything', '')).resolves.toBe(false);
    await expect(verifyPassword('anything', 'bcrypt$10$abc')).resolves.toBe(false);
    await expect(verifyPassword('anything', 'scrypt$16384$8$1$zzzz$zzzz')).resolves.toBe(false);
    await expect(
      verifyPassword('anything', 'scrypt$notanumber$8$1$00$00')
    ).resolves.toBe(false);
  });

  it('exposes a well-formed dummy hash for timing equalization', async () => {
    expect(DUMMY_PASSWORD_HASH).toMatch(/^scrypt\$\d+\$\d+\$\d+\$[0-9a-f]{32}\$[0-9a-f]+$/);
    await expect(verifyPassword('some-random-password-123', DUMMY_PASSWORD_HASH)).resolves.toBe(
      false
    );
  });
});
