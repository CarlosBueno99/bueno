import { expect, it } from 'vitest'
import { validateDemoUrl, demoObjectKey } from '../../server/services/archive'
it('restricts replay downloads and derives collision-resistant retry-stable keys', () => {
  expect(
    validateDemoUrl('http://replay123.valve.net/730/123.dem.bz2').hostname,
  ).toBe('replay123.valve.net')
  for (const url of [
    'http://127.0.0.1/730/1.dem.bz2',
    'http://replay1.valve.net.evil.test/730/1.dem.bz2',
    'https://user@replay1.valve.net/730/1.dem.bz2',
    'https://replay1.valve.net:4433/730/1.dem.bz2',
    'file:///etc/passwd',
  ])
    expect(() => validateDemoUrl(url)).toThrow()
  const a = demoObjectKey(
      '76561198000000000',
      'CSGO-AAAAA-BBBBB-CCCCC-DDDDD-EEEEE',
    ),
    b = demoObjectKey('76561198000000000', 'CSGO-AAAAA-BBBBB-CCCCC-DDDDD-FFFFF')
  expect(a).not.toBe(b)
})
