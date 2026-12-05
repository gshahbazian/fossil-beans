import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { getDbFrom } from '@/server/db/index'
import {
  games,
  playerStats,
  players,
  type GameInsert,
  type PlayerInsert,
  type PlayerStatsInsert,
} from '@/server/db/schema'
import { fetchGameIdsForDate } from '@/server/nba/game-log'

const NBA_HEADERS = {
  accept: 'application/json, text/plain, */*',
  origin: 'https://www.nba.com',
  referer: 'https://www.nba.com/',
  'user-agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
}
const GAME_INSERT_CHUNK_SIZE = 8
const NBA_FETCH_TIMEOUT_MS = 15_000
const PLAYER_INSERT_CHUNK_SIZE = 20
const PLAYER_STATS_INSERT_CHUNK_SIZE = 4

type InsertGamesEnv = Pick<
  Cloudflare.Env,
  'DB' | 'NBA_BOX_SCORE_URL' | 'NBA_GAME_LOG_URL' | 'NBA_SCOREBOARD_URL'
>

type InsertGamesOptions = {
  date?: string
  gameIds?: string[]
}

const todayScoreboardSchema = z.object({
  scoreboard: z.object({
    games: z.array(
      z.object({
        gameId: z.string(),
      })
    ),
  }),
})

const playerStatLineSchema = z.object({
  assists: z.number(),
  blocks: z.number(),
  fieldGoalsAttempted: z.number(),
  fieldGoalsMade: z.number(),
  foulsPersonal: z.number(),
  freeThrowsAttempted: z.number(),
  freeThrowsMade: z.number(),
  minutes: z.string().nullish(),
  plusMinusPoints: z.number(),
  points: z.number(),
  reboundsTotal: z.number(),
  steals: z.number(),
  threePointersAttempted: z.number(),
  threePointersMade: z.number(),
  turnovers: z.number(),
})

const playerSchema = z.object({
  personId: z.number(),
  jerseyNum: z.string(),
  statistics: playerStatLineSchema,
  name: z.string(),
})

const teamSchema = z.object({
  teamId: z.number(),
  score: z.number(),
  players: z.array(playerSchema),
})

const boxScoreSchema = z.object({
  game: z.object({
    gameId: z.string(),
    gameTimeUTC: z.string(),
    gameStatusText: z.string(),
    period: z.number(),
    homeTeam: teamSchema,
    awayTeam: teamSchema,
  }),
})

type PlayerStatLine = z.infer<typeof playerStatLineSchema>
type BoxScore = z.infer<typeof boxScoreSchema>

export type InsertGamesResult = {
  date?: string
  scoreboardGames: number
  upsertedGames: number
  upsertedPlayers: number
  upsertedPlayerStats: number
  skippedGames: string[]
  failedGames: string[]
}

class ForbiddenError extends Error {
  constructor(gameId: string) {
    super(`Forbidden: ${gameId}`)
    this.name = 'ForbiddenError'
  }
}

export async function insertGames(
  env: InsertGamesEnv,
  options: InsertGamesOptions = {}
) {
  const gameIds = await getGameIds(env, options)
  const result = await fetchBoxScores(env, gameIds)

  if (result.boxScores.length > 0) {
    await upsertBoxScores(env.DB, result.boxScores)
  }

  const playerCount = countUniquePlayers(result.boxScores)
  const playerStatsCount = result.boxScores.reduce(
    (count, boxScore) => count + getPlayerEntries(boxScore).length,
    0
  )

  return {
    date: options.date,
    scoreboardGames: gameIds.length,
    upsertedGames: result.boxScores.length,
    upsertedPlayers: playerCount,
    upsertedPlayerStats: playerStatsCount,
    skippedGames: result.skippedGames,
    failedGames: result.failedGames,
  } satisfies InsertGamesResult
}

async function getGameIds(env: InsertGamesEnv, options: InsertGamesOptions) {
  if (options.gameIds?.length) {
    return Array.from(new Set(options.gameIds))
  }

  if (options.date) {
    return await fetchGameIdsForDate(options.date, {
      baseUrl: env.NBA_GAME_LOG_URL,
      timeoutMs: NBA_FETCH_TIMEOUT_MS,
    })
  }

  return await fetchTodayGameIds(env)
}

async function fetchTodayGameIds(env: InsertGamesEnv) {
  const response = await fetchNba(env.NBA_SCOREBOARD_URL, {
    headers: NBA_HEADERS,
  })

  if (!response.ok) {
    throw new Error(`Failed to fetch NBA scoreboard: ${response.status}`)
  }

  const data = todayScoreboardSchema.parse(await response.json())
  return Array.from(new Set(data.scoreboard.games.map((game) => game.gameId)))
}

async function fetchBoxScores(env: InsertGamesEnv, gameIds: string[]) {
  const settled = await Promise.allSettled(
    gameIds.map((gameId) => fetchBoxScore(env, gameId))
  )
  const boxScores: BoxScore[] = []
  const skippedGames: string[] = []
  const failedGames: string[] = []

  for (const [index, result] of settled.entries()) {
    const gameId = gameIds[index]

    if (result.status === 'fulfilled') {
      boxScores.push(result.value)
      continue
    }

    if (result.reason instanceof ForbiddenError) {
      skippedGames.push(gameId)
      continue
    }

    failedGames.push(gameId)
    console.error(result.reason)
  }

  return { boxScores, skippedGames, failedGames }
}

async function fetchBoxScore(env: InsertGamesEnv, gameId: string) {
  const response = await fetchNba(
    `${env.NBA_BOX_SCORE_URL}/boxscore_${gameId}.json`,
    {
      headers: NBA_HEADERS,
    }
  )

  if (response.status === 403) {
    throw new ForbiddenError(gameId)
  }

  if (!response.ok) {
    throw new Error(
      `Failed to fetch NBA box score for ${gameId}: ${response.status}`
    )
  }

  return boxScoreSchema.parse(await response.json())
}

function fetchNba(input: RequestInfo | URL, init: RequestInit) {
  return fetch(input, {
    ...init,
    signal: AbortSignal.timeout(NBA_FETCH_TIMEOUT_MS),
  })
}

async function upsertBoxScores(dbBinding: D1Database, boxScores: BoxScore[]) {
  const db = getDbFrom(dbBinding)
  const now = new Date()
  const gameRows = boxScores.map((boxScore) => getGameRow(boxScore, now))
  const playerRows = getPlayerRows(boxScores)
  const playerStatsRows = getPlayerStatsRows(boxScores, now)

  for (const chunk of chunkRows(gameRows, GAME_INSERT_CHUNK_SIZE)) {
    await db
      .insert(games)
      .values(chunk)
      .onConflictDoUpdate({
        target: games.gameId,
        set: {
          gameTime: sql`excluded.game_time`,
          pstDate: sql`excluded.pst_date`,
          homeTeamId: sql`excluded.home_team_id`,
          awayTeamId: sql`excluded.away_team_id`,
          homeScore: sql`excluded.home_score`,
          awayScore: sql`excluded.away_score`,
          gameStatus: sql`excluded.game_status`,
          period: sql`excluded.period`,
          updatedAt: sql`excluded.updated_at`,
        },
      })
  }

  for (const chunk of chunkRows(playerRows, PLAYER_INSERT_CHUNK_SIZE)) {
    await db
      .insert(players)
      .values(chunk)
      .onConflictDoUpdate({
        target: players.playerId,
        set: {
          teamId: sql`excluded.team_id`,
          playerName: sql`excluded.player_name`,
          jerseyNum: sql`excluded.jersey_num`,
        },
      })
  }

  for (const chunk of chunkRows(
    playerStatsRows,
    PLAYER_STATS_INSERT_CHUNK_SIZE
  )) {
    await db
      .insert(playerStats)
      .values(chunk)
      .onConflictDoUpdate({
        target: [playerStats.gameId, playerStats.playerId],
        set: {
          teamId: sql`excluded.team_id`,
          minutesSeconds: sql`excluded.minutes_seconds`,
          points: sql`excluded.points`,
          rebounds: sql`excluded.rebounds`,
          assists: sql`excluded.assists`,
          steals: sql`excluded.steals`,
          blocks: sql`excluded.blocks`,
          fieldGoalsMade: sql`excluded.field_goals_made`,
          fieldGoalsAttempted: sql`excluded.field_goals_attempted`,
          threePointersMade: sql`excluded.three_pointers_made`,
          threePointersAttempted: sql`excluded.three_pointers_attempted`,
          freeThrowsMade: sql`excluded.free_throws_made`,
          freeThrowsAttempted: sql`excluded.free_throws_attempted`,
          turnovers: sql`excluded.turnovers`,
          fouls: sql`excluded.fouls`,
          plusMinus: sql`excluded.plus_minus`,
          espnPoints: sql`excluded.espn_points`,
          updatedAt: sql`excluded.updated_at`,
        },
      })
  }
}

function getGameRow(boxScore: BoxScore, updatedAt: Date): GameInsert {
  const gameTime = new Date(boxScore.game.gameTimeUTC)

  return {
    gameId: boxScore.game.gameId,
    gameTime,
    pstDate: formatPSTDate(gameTime),
    homeTeamId: boxScore.game.homeTeam.teamId,
    awayTeamId: boxScore.game.awayTeam.teamId,
    homeScore: boxScore.game.homeTeam.score,
    awayScore: boxScore.game.awayTeam.score,
    gameStatus: boxScore.game.gameStatusText,
    period: boxScore.game.period,
    updatedAt,
  }
}

function getPlayerRows(boxScores: BoxScore[]) {
  const rowsByPlayerId = new Map<number, PlayerInsert>()

  for (const boxScore of boxScores) {
    for (const { team, player } of getPlayerEntries(boxScore)) {
      rowsByPlayerId.set(player.personId, {
        playerId: player.personId,
        teamId: team.teamId,
        playerName: player.name,
        jerseyNum: player.jerseyNum,
      })
    }
  }

  return Array.from(rowsByPlayerId.values())
}

function getPlayerStatsRows(boxScores: BoxScore[], updatedAt: Date) {
  const rows: PlayerStatsInsert[] = []

  for (const boxScore of boxScores) {
    for (const { team, player } of getPlayerEntries(boxScore)) {
      const stats = player.statistics
      rows.push({
        gameId: boxScore.game.gameId,
        playerId: player.personId,
        teamId: team.teamId,
        minutesSeconds: parseMinutesToSeconds(stats.minutes),
        points: stats.points,
        rebounds: stats.reboundsTotal,
        assists: stats.assists,
        steals: stats.steals,
        blocks: stats.blocks,
        fieldGoalsMade: stats.fieldGoalsMade,
        fieldGoalsAttempted: stats.fieldGoalsAttempted,
        threePointersMade: stats.threePointersMade,
        threePointersAttempted: stats.threePointersAttempted,
        freeThrowsMade: stats.freeThrowsMade,
        freeThrowsAttempted: stats.freeThrowsAttempted,
        turnovers: stats.turnovers,
        fouls: stats.foulsPersonal,
        plusMinus: stats.plusMinusPoints,
        espnPoints: calculateEspnPoints(stats),
        updatedAt,
      })
    }
  }

  return rows
}

function getPlayerEntries(boxScore: BoxScore) {
  return [
    ...boxScore.game.homeTeam.players.map((player) => ({
      team: boxScore.game.homeTeam,
      player,
    })),
    ...boxScore.game.awayTeam.players.map((player) => ({
      team: boxScore.game.awayTeam,
      player,
    })),
  ]
}

function countUniquePlayers(boxScores: BoxScore[]) {
  const playerIds = new Set<number>()

  for (const boxScore of boxScores) {
    for (const { player } of getPlayerEntries(boxScore)) {
      playerIds.add(player.personId)
    }
  }

  return playerIds.size
}

function calculateEspnPoints(stats: PlayerStatLine) {
  return (
    stats.points +
    stats.threePointersMade +
    stats.fieldGoalsMade * 2 +
    stats.freeThrowsMade +
    stats.fieldGoalsAttempted * -1 +
    stats.freeThrowsAttempted * -1 +
    stats.reboundsTotal +
    stats.assists * 2 +
    stats.steals * 4 +
    stats.blocks * 4 +
    stats.turnovers * -2
  )
}

function parseMinutesToSeconds(iso: string | undefined | null) {
  if (!iso) return 0

  const match = iso.match(/^PT(?:(\d+)M)?(?:([\d.]+)S)?$/)
  if (!match) return 0

  const minutes = match[1] ? Number.parseInt(match[1], 10) : 0
  const seconds = match[2] ? Math.round(Number.parseFloat(match[2])) : 0
  return minutes * 60 + seconds
}

function formatPSTDate(date: Date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const year = getDatePart(parts, 'year')
  const month = getDatePart(parts, 'month')
  const day = getDatePart(parts, 'day')
  return `${year}-${month}-${day}`
}

function getDatePart(
  parts: Intl.DateTimeFormatPart[],
  type: 'year' | 'month' | 'day'
) {
  const part = parts.find((part) => part.type === type)
  if (!part) throw new Error(`Formatted date is missing its ${type}`)

  return part.value
}

function chunkRows<T>(rows: T[], size: number) {
  const chunks: T[][] = []

  for (let index = 0; index < rows.length; index += size) {
    chunks.push(rows.slice(index, index + size))
  }

  return chunks
}
