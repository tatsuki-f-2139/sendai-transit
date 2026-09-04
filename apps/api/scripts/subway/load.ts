// apps/api/scripts/subway/load.ts — build.ts が出した seed.sql を DB へ流す
//
//   pnpm --filter @sendai/api subway:load
import 'dotenv/config'
import { runApplySeed } from '../lib/applySeed'
import { BUILD_DIR } from './sources'

runApplySeed(BUILD_DIR, 'subway')
