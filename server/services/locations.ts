import { z } from 'zod'
// Shortcuts send "" for fields they could not resolve; treat those as absent.
const blank = (v: unknown) =>
  typeof v === 'string' && v.trim() === '' ? undefined : v
const optionalText = z.preprocess(blank, z.string().max(1000).optional())
const numeric = z
  .union([z.number(), z.string().trim().min(1)])
  .transform(Number)
  .pipe(z.number().finite())
export const locationInput = z
  .object({
    apiKey: z.string(),
    userId: z.string().min(1),
    url: z.string().url().max(4096),
    latitude: numeric.pipe(z.number().min(-90).max(90)),
    longitude: numeric.pipe(z.number().min(-180).max(180)),
    altitude: z.preprocess(blank, numeric.optional()),
    full: z.string().min(1).max(8192),
    street: optionalText,
    city: optionalText,
    state: optionalText,
    zip: optionalText,
    region: optionalText,
    phoneNumber: optionalText,
    label: optionalText,
  })
  .strip()
