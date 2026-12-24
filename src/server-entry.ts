import {
  createStartHandler,
  defaultStreamHandler,
} from '@tanstack/react-start/server'
import {
  DELETE_OLD_GAMES_CRON,
  deleteOldGames,
} from './server/jobs/delete-old-games'
import { insertGames } from './server/jobs/insert-games'
import { purgeSiteCache, updateAndPurge } from './server/cache-purge'
import { getUnknownRouteResponse } from './server/request-routing'

const startHandler = createStartHandler(defaultStreamHandler)

const INSERT_GAMES_PATH = '/api/insert-games'
const POSTHOG_INGEST_PATH = '/ingest'
const POSTHOG_INGEST_ORIGIN = 'https://us.i.posthog.com'

export default {
  async fetch(
    request: Request,
    workerEnv: Cloudflare.Env,
    ctx: ExecutionContext
  ): Promise<Response> {
    const url = new URL(request.url)

    if (isPostHogIngestPath(url.pathname)) {
      const response = await handlePostHogIngest(request, url)
      return preventCaching(response)
    }

    if (url.pathname === '/api/purge-cache' && request.method === 'POST') {
      const response = await handlePurge(request, workerEnv, ctx.cache)
      return preventCaching(response)
    }

    if (url.pathname === INSERT_GAMES_PATH && request.method === 'POST') {
      const response = await handleInsertGames(
        request,
        url,
        workerEnv,
        ctx.cache
      )
      return preventCaching(response)
    }

    const notFound = getUnknownRouteResponse(url.pathname)
    if (notFound) return notFound

    const response = await startHandler(request)
    return applyFrameworkCachePolicy(response)
  },

  async scheduled(
    controller: ScheduledController,
    workerEnv: Cloudflare.Env,
    ctx: ExecutionContext
  ) {
    if (controller.cron === DELETE_OLD_GAMES_CRON) {
      await handleScheduledDelete(controller, workerEnv)
      return
    }

    await handleScheduledInsert(controller, workerEnv, ctx.cache)
  },
} satisfies ExportedHandler<Cloudflare.Env>

function handlePostHogIngest(request: Request, requestUrl: URL) {
  const path = requestUrl.pathname.slice(POSTHOG_INGEST_PATH.length) || '/'
  const url = new URL(path + requestUrl.search, POSTHOG_INGEST_ORIGIN)
  const headers = new Headers(request.headers)
  headers.delete('cookie')

  const clientIp = request.headers.get('cf-connecting-ip')
  if (clientIp) {
    headers.set('x-forwarded-for', clientIp)
  }

  const requestInit = {
    body: request.body,
    duplex: 'half',
    headers,
    method: request.method,
    redirect: 'manual',
  } satisfies RequestInit & { duplex: 'half' }

  return fetch(new Request(url, requestInit))
}

function isPostHogIngestPath(pathname: string) {
  if (pathname === POSTHOG_INGEST_PATH) return true

  return pathname.startsWith(`${POSTHOG_INGEST_PATH}/`)
}

function applyFrameworkCachePolicy(response: Response) {
  if (response.status >= 400) return preventCaching(response)

  const hasCachePolicy =
    response.headers.has('cache-control') ||
    response.headers.has('cloudflare-cdn-cache-control')
  if (hasCachePolicy) return response

  return preventCaching(response)
}

function preventCaching(response: Response) {
  const noStoreResponse = new Response(response.body, response)
  noStoreResponse.headers.set('Cache-Control', 'no-store')
  noStoreResponse.headers.set('Cloudflare-CDN-Cache-Control', 'no-store')
  return noStoreResponse
}

async function handlePurge(
  request: Request,
  workerEnv: Cloudflare.Env,
  cache: CacheContext | undefined
): Promise<Response> {
  const unauthorized = getUnauthorizedResponse(request, workerEnv)
  if (unauthorized) {
    return unauthorized
  }

  try {
    const purged = await purgeSiteCache(cache)
    return Response.json({ ok: true, purged })
  } catch (error) {
    console.error('Manual cache purge failed', error)
    return Response.json(
      { ok: false, purged: false, error: getErrorMessage(error) },
      { status: 503 }
    )
  }
}

async function handleInsertGames(
  request: Request,
  requestUrl: URL,
  workerEnv: Cloudflare.Env,
  cache: CacheContext | undefined
) {
  const unauthorized = getUnauthorizedResponse(request, workerEnv)
  if (unauthorized) {
    return unauthorized
  }

  const date = requestUrl.searchParams.get('date') ?? undefined
  const gameIds = getGameIds(requestUrl)

  try {
    const result = await updateAndPurge(
      () => insertGames(workerEnv, { date, gameIds }),
      cache
    )

    return Response.json({ ok: true, ...result })
  } catch (error) {
    console.error('Manual NBA game insert failed', error)

    return Response.json({ error: getErrorMessage(error) }, { status: 500 })
  }
}

function getGameIds(requestUrl: URL) {
  const value = requestUrl.searchParams.get('gameIds')
  if (!value) return undefined

  return value.split(',').filter(Boolean)
}

function getUnauthorizedResponse(request: Request, workerEnv: Cloudflare.Env) {
  if (!workerEnv.PURGE_SECRET) {
    return Response.json(
      { error: 'Authenticated endpoint not configured' },
      { status: 503 }
    )
  }

  const auth = request.headers.get('authorization')
  if (auth !== `Bearer ${workerEnv.PURGE_SECRET}`) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 })
  }
}

async function handleScheduledDelete(
  controller: ScheduledController,
  workerEnv: Cloudflare.Env
) {
  try {
    console.log('Scheduled old game delete started', {
      cron: controller.cron,
      scheduledTime: getScheduledTime(controller),
    })

    const result = await deleteOldGames(workerEnv)
    console.log('Scheduled old game delete completed', result)
  } catch (error) {
    console.error('Scheduled old game delete failed', error)
    throw error
  }
}

async function handleScheduledInsert(
  controller: ScheduledController,
  workerEnv: Cloudflare.Env,
  cache: CacheContext | undefined
) {
  try {
    console.log('Scheduled NBA game insert started', {
      cron: controller.cron,
      scheduledTime: getScheduledTime(controller),
    })

    const result = await updateAndPurge(() => insertGames(workerEnv), cache)
    console.log('Scheduled NBA game insert completed', result)
  } catch (error) {
    console.error('Scheduled NBA game insert failed', error)
    throw error
  }
}

function getScheduledTime(controller: ScheduledController) {
  if (!controller.scheduledTime) return undefined

  return new Date(controller.scheduledTime).toISOString()
}

function getErrorMessage(cause: unknown) {
  if (cause instanceof Error) return cause.message

  return 'Unknown error'
}
