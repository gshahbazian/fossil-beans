import { lt, sql } from 'drizzle-orm'
import { getDbFrom } from '@/server/db/index'
import { games } from '@/server/db/schema'

export const DELETE_OLD_GAMES_CRON = '0 10 * * *'

const RETENTION_MODIFIER = '-7 days'

export async function deleteOldGames(env: Pick<Cloudflare.Env, 'DB'>) {
  const db = getDbFrom(env.DB)
  const cutoffDate = sql`(select date(max(${games.pstDate}), ${RETENTION_MODIFIER}) from ${games})`

  const deletedGames = await db
    .delete(games)
    .where(lt(games.pstDate, cutoffDate))
    .returning({ gameId: games.gameId })

  return { deletedGames: deletedGames.length }
}
