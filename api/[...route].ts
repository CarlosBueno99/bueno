import { getApp } from '../server/runtime'
// Vercel's fetch export receives a Web Request and preserves its abort signal.
export const runtime = 'nodejs'
export const maxDuration = 30
export default {
  fetch(request: Request) {
    return getApp().fetch(request)
  },
}
