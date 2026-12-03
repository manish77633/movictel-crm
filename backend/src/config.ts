import dotenv from 'dotenv'
import { existsSync } from 'node:fs'
dotenv.config({ path: existsSync('.env') ? '.env' : 'backend/.env' })
export const env = process.env
export const production = env.NODE_ENV === 'production'
export const frontend = env.FRONTEND_ORIGIN || 'http://localhost:3000'
const localFrontend = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.exec(frontend)
const frontendOrigins = new Set([frontend])
if (!production && localFrontend) {
  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    frontendOrigins.add('http://' + host + (localFrontend[1] ?? ''))
  }
}
export const allowsFrontendOrigin = (origin: string | undefined) =>
  !origin || frontendOrigins.has(origin)
export const cookie = { httpOnly: true, secure: production, sameSite: 'lax' as const, path: '/' }

export function required(name: string) {
  const value = env[name]
  if (!value) throw Object.assign(new Error('Required configuration is missing.'), { status: 503 })
  return value
}
