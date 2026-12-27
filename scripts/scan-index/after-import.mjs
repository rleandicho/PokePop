/**
 * Updates the card scanner once an import script finishes. Add ONE line to any
 * script that writes tcg_cards:
 *
 *   import './scan-index/after-import.mjs'                  // always writes
 *   import './scan-index/after-import.mjs?needs=--apply'    // only writes with --apply
 *
 * Skipped on dry runs, on failure, and when --no-scan-index is passed.
 */
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const needs = new URL(import.meta.url).searchParams.get('needs')
const args = process.argv.slice(2)
const wrote = !args.includes('--dry-run') && (!needs || args.includes(needs))

// 'exit' also fires when a script ends through process.exit(0)
if (wrote && !args.includes('--no-scan-index')) process.on('exit', code => {
  if (code !== 0) return
  console.log('\nUpdating the card scanner…')
  const r = spawnSync(process.execPath, [path.join(here, 'build.mjs')], { cwd: path.join(here, '..', '..'), stdio: 'inherit' })
  if (r.status !== 0) console.error('\n⚠ The import worked, but the scanner was NOT updated. Run: npm run build-scan-index')
})
