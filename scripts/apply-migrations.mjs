import { Client } from 'pg'
import fs from 'node:fs'
import path from 'node:path'

const url = process.env.DATABASE_URL
if (!url) {
  console.error('DATABASE_URL is required. Never use the production database for routine development.')
  process.exit(1)
}

const migrationsDir = path.join(process.cwd(), 'supabase', 'migrations')
const files = fs.readdirSync(migrationsDir).filter((name) => /^\d{4}_.*\.sql$/.test(name)).sort()

const client = new Client({ connectionString: url, ssl: { rejectUnauthorized: false } })
await client.connect()

try {
  for (const file of files) {
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8')
    await client.query(sql)
    console.log(`applied ${file}`)
  }
} finally {
  await client.end()
}
