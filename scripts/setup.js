import { mkdir } from 'fs/promises'
import { existsSync } from 'fs'

const dirs = ['sessions', 'logs']

const setup = async () => {
  // Some npm versions run prepare during pack and forward its stdout into --json output.
  for (const dir of dirs) {
    if (!existsSync(dir)) {
      await mkdir(dir, { recursive: true })
      console.error(`Created ${dir}/`)
    }
  }

  console.error('szkrabok installed. No browser found? Run: szkrabok doctor install')
}

setup().catch(console.error)
