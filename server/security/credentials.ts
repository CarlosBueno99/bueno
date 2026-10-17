import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  timingSafeEqual,
  createHash,
} from 'node:crypto'
export type Keyring = Record<string, string>
function keyFor(keys: Keyring, version: string) {
  const key = Buffer.from(keys[version] ?? '', 'base64')
  if (key.length !== 32) throw new Error('Credential key unavailable')
  return key
}
export function encryptCredential(
  value: string,
  user: string,
  field: string,
  keys: Keyring,
  version: string,
) {
  const nonce = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', keyFor(keys, version), nonce)
  cipher.setAAD(Buffer.from(JSON.stringify([version, user, field])))
  const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
  return JSON.stringify({
    v: version,
    n: nonce.toString('base64'),
    t: cipher.getAuthTag().toString('base64'),
    b: body.toString('base64'),
  })
}
export function decryptCredential(
  value: string,
  user: string,
  field: string,
  keys: Keyring,
) {
  const e = JSON.parse(value),
    decipher = createDecipheriv(
      'aes-256-gcm',
      keyFor(keys, e.v),
      Buffer.from(e.n, 'base64'),
    )
  decipher.setAAD(Buffer.from(JSON.stringify([e.v, user, field])))
  decipher.setAuthTag(Buffer.from(e.t, 'base64'))
  return Buffer.concat([
    decipher.update(Buffer.from(e.b, 'base64')),
    decipher.final(),
  ]).toString('utf8')
}
export function secretMatches(actual: unknown, expected: string | undefined) {
  return (
    typeof actual === 'string' &&
    !!expected &&
    timingSafeEqual(
      createHash('sha256').update(actual).digest(),
      createHash('sha256').update(expected).digest(),
    )
  )
}
