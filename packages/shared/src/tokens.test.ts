import { describe, expect, it } from 'vitest';
import { hashToken, isTokenShaped, newToken } from './tokens.js';

describe('tokens', () => {
  it('are unique, URL-safe and 32 bytes long', () => {
    const tokens = Array.from({ length: 200 }, newToken);
    expect(new Set(tokens).size).toBe(200);
    for (const t of tokens) {
      expect(isTokenShaped(t)).toBe(true);
      expect(Buffer.from(t, 'base64url')).toHaveLength(32);
    }
  });
  it('hash deterministically and never to the token itself', () => {
    expect(hashToken('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
  it('rejects anything that is not token shaped', () => {
    for (const bad of ['', 'short', `${newToken()}x`, '../../etc/passwd', null, 42]) expect(isTokenShaped(bad)).toBe(false);
  });
});
