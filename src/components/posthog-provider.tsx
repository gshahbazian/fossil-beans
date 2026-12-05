import posthog from 'posthog-js'
import { PostHogProvider as PHProvider } from 'posthog-js/react'
import { env } from '@/lib/env'
import { useMountEffect } from '@/hooks/use-mount-effect'

const DEFAULT_POSTHOG_HOST = '/ingest'

export function PostHogProvider({ children }: { children: React.ReactNode }) {
  useMountEffect(() => {
    if (!env.VITE_POSTHOG_KEY) return

    posthog.init(env.VITE_POSTHOG_KEY, {
      api_host: env.VITE_POSTHOG_HOST ?? DEFAULT_POSTHOG_HOST,
      defaults: '2026-08-30',
    })
  })

  return <PHProvider client={posthog}>{children}</PHProvider>
}
