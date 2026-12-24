import { bindings, defineConfig, triggers } from 'cf/config'

export default defineConfig({
  worker: {
    name: 'fossil-beans',
    compatibilityDate: '2026-08-04',
    entrypoint: './src/server-entry.ts',
    cache: {
      enabled: true,
      crossVersionCache: false,
    },
    observability: {
      enabled: true,
      logs: {
        enabled: true,
        invocationLogs: true,
        persist: true,
      },
      traces: {
        enabled: false,
      },
    },
    triggers: [
      triggers.scheduled({
        schedule: '*/10 23,0-8 * * *',
      }),
      triggers.scheduled({
        schedule: '0,10,20,30 9 * * *',
      }),
      triggers.scheduled({
        schedule: '0 10 * * *',
      }),
    ],
    env: {
      NBA_GAME_LOG_URL: bindings.text(
        'https://stats.nba.com/stats/leaguegamelog'
      ),
      NBA_BOX_SCORE_URL: bindings.text(
        'https://nba-prod-us-east-1-mediaops-stats.s3.amazonaws.com/NBA/liveData/boxscore'
      ),
      NBA_SCOREBOARD_URL: bindings.text(
        'https://nba-prod-us-east-1-mediaops-stats.s3.amazonaws.com/NBA/liveData/scoreboard/todaysScoreboard_00.json'
      ),
      DB: bindings.d1({
        name: 'fossil-beans',
        id: '469df9d3-ce24-4e94-858c-7458fbdd82f5',
      }),
      ASSETS: bindings.assets(),
      PURGE_SECRET: bindings.secret(),
    },
  },
})
