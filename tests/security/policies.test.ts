import { describe, expect, it } from 'vitest'
import {
  canReadNote,
  canReadLocations,
  canAssignRole,
  rank,
} from '../../server/auth/policies'
describe('authorization boundaries', () => {
  it('recognizes viewer rank zero without granting relatives a ranked capability', () => {
    expect(rank('viewer')).toBe(0)
    expect(rank('relatives')).toBe(-1)
    expect(
      canReadNote(
        { id: 'a', role: 'viewer' },
        { userId: 'b', accessLevel: 'viewer' },
      ),
    ).toBe(true)
    expect(
      canReadNote(
        { id: 'a', role: 'relatives' },
        { userId: 'b', accessLevel: 'viewer' },
      ),
    ).toBe(false)
  })
  it('authorizes location callers rather than target roles', () => {
    expect(
      canReadLocations({ id: 'a', role: 'viewer' }, 'owner', 'owner'),
    ).toBe(false)
    expect(
      canReadLocations({ id: 'a', role: 'relatives' }, 'owner', 'owner'),
    ).toBe(true)
    expect(canReadLocations({ id: 'a', role: 'owner' }, 'other', 'owner')).toBe(
      false,
    )
  })
  it('requires owner to grant or remove owner', () => {
    expect(canAssignRole('admin', 'viewer', 'owner')).toBe(false)
    expect(canAssignRole('admin', 'owner', 'viewer')).toBe(false)
    expect(canAssignRole('owner', 'viewer', 'owner')).toBe(true)
    expect(canAssignRole('viewer', 'viewer', 'editor')).toBe(false)
  })
})
