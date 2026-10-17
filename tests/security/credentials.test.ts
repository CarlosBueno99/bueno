import { expect, it } from 'vitest'
import {
  encryptCredential,
  decryptCredential,
} from '../../server/security/credentials'
it('authenticates ciphertext against its user, field and key version', () => {
  const keys = { v1: Buffer.alloc(32, 7).toString('base64') }
  const encrypted = encryptCredential('token', 'user-a', 'spotify', keys, 'v1')
  expect(encrypted).not.toContain('token')
  expect(decryptCredential(encrypted, 'user-a', 'spotify', keys)).toBe('token')
  expect(() =>
    decryptCredential(encrypted, 'user-b', 'spotify', keys),
  ).toThrow()
  expect(() => decryptCredential(encrypted, 'user-a', 'steam', keys)).toThrow()
  expect(() => decryptCredential(encrypted, 'user-a', 'spotify', {})).toThrow()
  expect(encryptCredential('token', 'user-a', 'spotify', keys, 'v1')).not.toBe(
    encrypted,
  )
})
