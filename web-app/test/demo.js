// Tries the app against the mock portal with throwaway data. The captcha there is always Q7RX.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { startMock } from './mock-portal.js'

process.env.PORTAL_URL = (await startMock()).url
process.env.DATA_DIR = mkdtempSync(`${tmpdir()}/leads-demo-`)
process.env.PORT ??= '3001'
await import('../server.js')
