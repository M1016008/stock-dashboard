// The first import of a test that writes the database the isolated test runtime hands it (STOCKBOARD_DB_PATH), 12/30 ②-3:
// it runs before the test's other imports, so the test stops before anything opens a database unless that path is a plain
// file (no link, no second name) really inside the runtime's stockboard-test- root. The message names the package.json script.
import fs from 'node:fs'
import path from 'node:path'
import { assertIsolatedTestDatabase } from './isolated-test-guard'

const repo = path.resolve(__dirname, '../..')
const file = path.relative(repo, fs.realpathSync(process.argv[1] ?? '.'))
const scripts: Record<string, string> = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')).scripts
const script = Object.keys(scripts).find((name) => scripts[name].includes(`-- tsx ${file}`)) ?? file
assertIsolatedTestDatabase(process.env.STOCKBOARD_DB_PATH, script)
