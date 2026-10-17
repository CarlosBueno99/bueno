import { createFileRoute, lazyRouteComponent } from '@tanstack/react-router'

export const Route = createFileRoute('/youtube')({
  validateSearch: (search: Record<string, unknown>) => ({
    youtube: search.youtube as string | undefined,
    error: search.error as string | undefined,
  }),
  component: lazyRouteComponent(() => import('./-youtube-page')),
})
