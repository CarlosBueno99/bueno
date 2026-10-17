import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { fixture, testConfig } from '../fixtures'
import {
  credentials,
  users,
  notes,
  jobs,
  locations,
} from '../../server/db/schema'
let f: Awaited<ReturnType<typeof fixture>>
beforeEach(async () => {
  f = await fixture()
})
afterEach(async () => {
  await f.pg.close()
})
describe('Hono contracts and database enforcement', () => {
  it('defaults concurrent self creation to viewer and preserves reviewed roles', async () => {
    const responses = await Promise.all([
      f.request('/api/me', 'user_new'),
      f.request('/api/me', 'user_new'),
    ])
    expect((await responses[0].json()).role).toBe('viewer')
    expect((await responses[1].json())._id).toBe(
      (
        await f.db.select().from(users).where(eq(users.clerkUserId, 'user_new'))
      )[0].id,
    )
    expect((await (await f.request('/api/me', 'user_owner')).json()).role).toBe(
      'owner',
    )
  })
  it('checks note rank, denies elevated writes and unrelated deletes', async () => {
    expect((await f.request('/api/notes')).status).toBe(401)
    expect(
      (
        await f.request('/api/notes', 'user_viewer', 'POST', {
          title: 'bad',
          content: 'x',
          accessLevel: 'viewer',
        })
      ).status,
    ).toBe(403)
    expect(
      (
        await f.request('/api/notes', 'user_editor', 'POST', {
          title: 'bad',
          content: 'x',
          accessLevel: 'owner',
        })
      ).status,
    ).toBe(403)
    const created = await f.request('/api/notes', 'user_editor', 'POST', {
        title: 'Visible',
        content: 'x',
        accessLevel: 'viewer',
      }),
      note = await created.json()
    expect(created.status).toBe(201)
    expect(
      await (await f.request('/api/notes', 'user_viewer')).json(),
    ).toHaveLength(1)
    expect(
      await (await f.request('/api/notes', 'user_relative')).json(),
    ).toEqual([])
    expect(
      (await f.request(`/api/notes/${note._id}`, 'user_viewer', 'DELETE'))
        .status,
    ).toBe(404)
    expect(
      (await f.request(`/api/notes/${note._id}`, 'user_admin', 'DELETE'))
        .status,
    ).toBe(200)
  })
  it('never returns credentials and rejects masked-secret replacement', async () => {
    const secret = 'real-synthetic-token'
    expect(
      (
        await f.request('/api/settings', 'user_owner', 'PATCH', {
          steamApiKey: secret,
          shareCodeAuthToken: secret,
          steamId: '76561198000000000',
        })
      ).status,
    ).toBe(200)
    const safe = await (await f.request('/api/settings', 'user_owner')).json()
    expect(JSON.stringify(safe)).not.toContain(secret)
    expect(safe.hasSteamApiKey).toBe(true)
    expect(
      (await f.db.select().from(credentials))[0].steamApiKey,
    ).not.toContain(secret)
    expect(
      (
        await f.request('/api/settings', 'user_owner', 'PATCH', {
          steamApiKey: 'sk_********',
        })
      ).status,
    ).toBe(422)
    expect(
      (
        await f.request('/api/settings', 'user_owner', 'PATCH', {
          steamApiKey: '',
        })
      ).status,
    ).toBe(200)
    expect((await f.db.select().from(credentials))[0].steamApiKey).toBeTruthy()
  })
  it('does not let admins grant owner or demote designated owner', async () => {
    expect(
      (
        await f.request(
          `/api/admin/users/${f.viewer.id}/permission`,
          'user_admin',
          'PATCH',
          { role: 'owner' },
        )
      ).status,
    ).toBe(403)
    expect(
      (
        await f.request(
          `/api/admin/users/${f.owner.id}/permission`,
          'user_owner',
          'PATCH',
          { role: 'viewer' },
        )
      ).status,
    ).toBe(409)
    expect(
      (
        await f.request(
          `/api/admin/users/${f.viewer.id}/permission`,
          'user_owner',
          'PATCH',
          { role: 'invented' },
        )
      ).status,
    ).toBe(422)
    expect(
      (
        await f.request(
          `/api/admin/users/${f.viewer.id}/permission`,
          'user_owner',
          'PATCH',
          { role: 'relatives' },
        )
      ).status,
    ).toBe(200)
  })
  it('keeps Shortcuts auth, binds owner, preserves zero coordinates and altitude', async () => {
    const body = {
      apiKey: testConfig.locationApiKey,
      userId: 'legacy-owner',
      url: 'https://maps.apple.com/?ll=0,0',
      latitude: '0',
      longitude: 0,
      altitude: 0,
      full: 'Synthetic point',
    }
    expect(
      (
        await f.request('/api/location', undefined, 'POST', {
          ...body,
          apiKey: 'wrong',
        })
      ).status,
    ).toBe(401)
    expect(
      (
        await f.request('/api/location', undefined, 'POST', {
          ...body,
          userId: f.viewer.id,
        })
      ).status,
    ).toBe(400)
    const response = await f.request('/api/location', undefined, 'POST', body),
      result = await response.json()
    expect(response.status).toBe(200)
    expect(result).toMatchObject({
      success: true,
      data: { insertedDate: expect.any(String) },
    })
    // Older Shortcut payloads: blank optional fields and unknown keys.
    expect(
      (
        await f.request('/api/location', undefined, 'POST', {
          ...body,
          altitude: '',
          city: '',
          country: 'Nowhere',
        })
      ).status,
    ).toBe(200)
    const [location] = await f.db
      .select()
      .from(locations)
      .orderBy(locations.insertedDate)
    expect(location).toMatchObject({
      userId: f.owner.id,
      latitude: 0,
      longitude: 0,
      altitude: 0,
    })
    expect(
      (await f.request('/api/location/history?target=owner', 'user_viewer'))
        .status,
    ).toBe(403)
    expect(
      await (
        await f.request('/api/location/history?target=owner', 'user_relative')
      ).json(),
    ).toHaveLength(2)
    expect(
      (
        await f.request('/api/location', undefined, 'POST', {
          ...body,
          latitude: 91,
        })
      ).status,
    ).toBe(400)
  })
  it('deduplicates active jobs and denies anonymous provider work', async () => {
    expect(
      (await f.request('/api/jobs', undefined, 'POST', { kind: 'cs2' })).status,
    ).toBe(401)
    expect(
      (await f.request('/api/jobs', 'user_viewer', 'POST', { kind: 'cs2' }))
        .status,
    ).toBe(403)
    const a = await (
        await f.request('/api/jobs', 'user_owner', 'POST', { kind: 'cs2' })
      ).json(),
      b = await (
        await f.request('/api/jobs', 'user_owner', 'POST', { kind: 'cs2' })
      ).json()
    expect(a._id).toBe(b._id)
    expect(await f.db.select().from(jobs)).toHaveLength(1)
  })
  it('keeps API 404 separate from SPA and declares missing demo artifact', async () => {
    expect((await f.request('/api/unknown')).status).toBe(404)
    expect((await f.request('/api/cs')).status).toBe(404)
    expect(
      (
        await f.request('/api/cs/archive', 'user_owner', 'POST', {
          demoUrl: 'http://127.0.0.1/secret',
          filename: 'x',
        })
      ).status,
    ).toBe(422)
  })
  it('marks legacy GET job triggers deprecated in favor of POST /api/jobs', async () => {
    const response = await f.request('/api/cs/matches', 'user_owner')
    expect(response.status).toBe(202)
    expect(response.headers.get('deprecation')).toBe('@1792195200')
    expect(response.headers.get('link')).toBe('</api/jobs>; rel="successor-version"')
    const download = await f.request('/api/cs/download?shareCode=bad', 'user_owner')
    expect(download.headers.get('deprecation')).toBe('@1792195200')
  })
  it('bounds profile image URLs', async () => {
    const image = `https://example.test/${'a'.repeat(4100)}`
    expect(
      (await f.request('/api/users/me', 'user_owner', 'PATCH', { image })).status,
    ).toBe(422)
  })
})
