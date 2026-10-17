import { expect, it } from 'vitest'
import {
  transformSnapshot,
  canonicalHash,
  sourceTables,
} from '../../scripts/migration/transform'
const user = {
  _id: 'legacy',
  _creationTime: 0,
  name: 'Owner',
  email: 'owner@example.test',
  tokenIdentifier: 'not-an-assumed-clerk-format',
}
const snapshot = () =>
  Object.fromEntries(
    sourceTables.map((table) => [
      table,
      table === 'users'
        ? [user]
        : table === 'permissions'
          ? [
              {
                _id: 'permission',
                _creationTime: 0,
                userId: 'legacy',
                role: 'owner',
              },
            ]
          : [],
    ]),
  ) as any
const mapping = {
  legacy: { clerkUserId: 'user_owner', role: 'owner' as const },
}
it('requires complete export and explicit verified identity mapping', () => {
  expect(() =>
    transformSnapshot(
      { ...snapshot(), tasks: undefined },
      mapping,
      'user_owner',
    ),
  ).toThrow()
  expect(() => transformSnapshot(snapshot(), {}, 'user_owner')).toThrow()
  expect(() =>
    transformSnapshot(
      snapshot(),
      { legacy: { clerkUserId: 'user_owner', role: 'viewer' } },
      'user_owner',
    ),
  ).toThrow()
})
it('deterministically recreates identities and retains unused rows for archival', () => {
  const input = snapshot()
  input.tasks = [
    { _id: 'task', _creationTime: 0, text: 'retained', isCompleted: false },
  ]
  const a = transformSnapshot(input, mapping, 'user_owner'),
    b = transformSnapshot(input, mapping, 'user_owner')
  expect(a).toEqual(b)
  expect(a.find((r: any) => r.sourceTable === 'tasks')?.disposition).toBe(
    'archive',
  )
  expect(a.find((r: any) => r.sourceTable === 'users')?.value).toMatchObject({
    clerkUserId: 'user_owner',
    role: 'owner',
    createdAt: new Date(0),
  })
})
it('rejects orphan relationships, duplicate singleton rows, invalid times and source fields', () => {
  const orphan = snapshot()
  orphan.privateNotes = [
    {
      _id: 'note',
      _creationTime: 0,
      userId: 'missing',
      title: 'x',
      content: 'x',
      createdAt: 0,
      updatedAt: 0,
      accessLevel: 'viewer',
    },
  ]
  expect(() => transformSnapshot(orphan, mapping, 'user_owner')).toThrow()
  const duplicate = snapshot()
  duplicate.websiteSettings = [
    { _id: 's1', _creationTime: 0, userId: 'legacy' },
    { _id: 's2', _creationTime: 0, userId: 'legacy' },
  ]
  expect(() => transformSnapshot(duplicate, mapping, 'user_owner')).toThrow()
  const date = snapshot()
  date.locations = [
    {
      _id: 'loc',
      _creationTime: 0,
      userId: 'legacy',
      url: 'https://maps.apple.com',
      latitude: 0,
      longitude: 0,
      insertedDate: 'invalid',
      displayName: 'x',
    },
  ]
  expect(() => transformSnapshot(date, mapping, 'user_owner')).toThrow()
  const unknown = snapshot()
  unknown.users[0] = { ...user, unhandled: 'data' }
  expect(() => transformSnapshot(unknown, mapping, 'user_owner')).toThrow()
})
it('canonical hashes preserve array order and ignore object key order', () => {
  expect(canonicalHash({ b: 2, a: 1 })).toBe(canonicalHash({ a: 1, b: 2 }))
  expect(canonicalHash([1, 2])).not.toBe(canonicalHash([2, 1]))
})
it('quarantines orphan-owned data only when the explicit archival policy is enabled', () => {
  const input = snapshot()
  input.steamData = [{ _id: 'historical', _creationTime: 0, userId: 'deleted-user', recentGames: [], lastUpdated: 0 }]
  expect(() => transformSnapshot(input, mapping, 'user_owner')).toThrow('Orphan user relationship')
  expect(transformSnapshot(input, mapping, 'user_owner', { quarantineOrphans: true }).find(row => row.sourceTable === 'steamData')).toMatchObject({ targetId: null, disposition: 'archive', source: { userId: 'deleted-user' } })
})

it('retains Convex special-float source values while normalizing unavailable SQL altitude', () => {
  const input = snapshot()
  const location = {
    _id: 'location', _creationTime: 0, userId: 'legacy',
    url: 'https://maps.apple.com', latitude: 0, longitude: 0,
    insertedDate: '1970-01-01T00:00:00.000Z', displayName: 'Synthetic point',
  }
  const encode = (number: number) => {
    const bytes = Buffer.alloc(8); bytes.writeDoubleLE(number)
    return { $float: bytes.toString('base64') }
  }
  for (const unavailable of [NaN, Infinity, -Infinity]) {
    input.locations = [{ ...location, altitude: encode(unavailable) }]
    const row = transformSnapshot(input, mapping, 'user_owner').find(r => r.sourceTable === 'locations')!
    expect(row.value).toMatchObject({ latitude: 0, longitude: 0, altitude: null })
    expect(row.source.altitude).toEqual(encode(unavailable))
  }
  input.locations = [{ ...location, altitude: 0 }]
  expect(transformSnapshot(input, mapping, 'user_owner').find(r => r.sourceTable === 'locations')?.value?.altitude).toBe(0)
  input.locations = [{ ...location, longitude: encode(NaN) }]
  expect(transformSnapshot(input, mapping, 'user_owner').find(r => r.sourceTable === 'locations')).toMatchObject({ targetId: null, disposition: 'archive', source: { longitude: encode(NaN) } })
  for (const malformed of [{ $float: 'invalid' }, { ...encode(NaN), extra: true }, encode(123)]) {
    input.locations = [{ ...location, altitude: malformed }]
    expect(() => transformSnapshot(input, mapping, 'user_owner')).toThrow()
  }
})
