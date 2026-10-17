import { HeadObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { Upload } from '@aws-sdk/lib-storage'
import { Readable, Transform } from 'node:stream'
import { shareCodePattern } from '../../shared/contracts'
export function validateDemoUrl(value: string) {
  const url = new URL(value)
  // Valve currently uses replay<number>.valve.net. No user-controlled destinations.
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    !/^replay\d+\.valve\.net$/.test(url.hostname) ||
    url.username ||
    url.password ||
    url.port ||
    !/^\/730\/[\w./-]+\.dem\.bz2$/.test(url.pathname) ||
    url.search ||
    url.hash
  )
    throw new Error('Demo URL is not an approved Valve replay URL')
  return url
}
export function demoObjectKey(steamId: string, shareCode: string) {
  if (!/^7656119\d{10}$/.test(steamId) || !shareCodePattern.test(shareCode))
    throw new Error('Invalid archive identity')
  return `${steamId}/${shareCode}.dem.bz2`
}
export async function archiveDemo(
  steamId: string,
  shareCode: string,
  demoUrl: string,
) {
  const path = process.env.CS2_DEMOS_S3_PATH?.match(
    /^s3:\/\/([^/]+)(?:\/(.*))?$/,
  )
  if (!path) throw new Error('CS2_DEMOS_S3_PATH is not configured')
  const key = [path[2]?.replace(/\/$/, ''), demoObjectKey(steamId, shareCode)]
      .filter(Boolean)
      .join('/'),
    client = new S3Client({ region: process.env.AWS_REGION ?? 'us-east-1' })
  try {
    const head = await client.send(
      new HeadObjectCommand({ Bucket: path[1], Key: key }),
    )
    if (
      head.Metadata?.sharecode !== shareCode ||
      head.Metadata?.steamid !== steamId ||
      !head.ContentLength
    )
      throw new Error('Archive object identity mismatch')
    return `s3://${path[1]}/${key}`
  } catch (error: any) {
    if (error.$metadata?.httpStatusCode !== 404)
      throw new Error('S3 archive availability check failed')
  }
  let url = validateDemoUrl(demoUrl),
    response: Response | undefined
  for (let i = 0; i < 4; i++) {
    response = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(300000),
    })
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location')
      await response.body?.cancel()
      if (!location) throw new Error('Replay redirect invalid')
      url = validateDemoUrl(new URL(location, url).toString())
      continue
    }
    break
  }
  if (!response?.ok || !response.body)
    throw new Error('Valve replay download failed')
  const maxBytes = 1024 * 1024 * 1024
  let size = 0
  const limiter = new Transform({
    transform(chunk, _encoding, callback) {
      size += chunk.length
      callback(
        size > maxBytes ? new Error('Replay exceeds archive size limit') : null,
        chunk,
      )
    },
  })
  const upload = new Upload({
    client,
    params: {
      Bucket: path[1],
      Key: key,
      Body: Readable.fromWeb(response.body as any).pipe(limiter),
      ContentType: 'application/x-bzip2',
      Metadata: { sharecode: shareCode, steamid: steamId },
    },
    partSize: 5 * 1024 * 1024,
    queueSize: 2,
    leavePartsOnError: false,
  })
  await upload.done()
  return `s3://${path[1]}/${key}`
}
