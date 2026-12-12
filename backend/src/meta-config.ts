import { z } from 'zod'
import { env } from './config.js'
import {
  createTokenCipher,
  encryptionKeyVersionPattern,
  isTokenEncryptionKey,
} from './token-encryption.js'

const url = z.url().refine((value) => {
  if (!URL.canParse(value)) return false
  const parsed = new URL(value)
  return (
    !parsed.username &&
    !parsed.password &&
    !parsed.hash &&
    (parsed.protocol === 'https:' ||
      (parsed.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)))
  )
})
const key = z.string().refine(isTokenEncryptionKey)
const version = z.string().regex(encryptionKeyVersionPattern)
const previousKeys = z
  .string()
  .transform((value, ctx): unknown => {
    try {
      return JSON.parse(value)
    } catch {
      ctx.addIssue({ code: 'custom', message: 'Invalid keyring JSON.' })
      return z.NEVER
    }
  })
  .pipe(z.record(version, key))
const schema = z.object({
  META_APP_ID: z.string().regex(/^\d+$/),
  META_APP_SECRET: z.string().min(1),
  META_WEBHOOK_VERIFY_TOKEN: z.string().min(1),
  META_OAUTH_REDIRECT_URI: url,
  META_GRAPH_VERSION: z.string().regex(/^v\d+\.\d+$/),
  TOKEN_ENCRYPTION_KEY: key,
  TOKEN_ENCRYPTION_KEY_VERSION: version.default('1'),
  TOKEN_ENCRYPTION_PREVIOUS_KEYS: previousKeys.optional(),
  META_POLL_INTERVAL_SECONDS: z.coerce.number().int().min(30).max(3600).optional(),
  META_AUTO_SYNC: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  META_FRONTEND_REDIRECT_URL: url,
})

const feedbackSchema = schema.pick({
  META_GRAPH_VERSION: true,
  TOKEN_ENCRYPTION_KEY: true,
  TOKEN_ENCRYPTION_KEY_VERSION: true,
  TOKEN_ENCRYPTION_PREVIOUS_KEYS: true,
})

function readConfig<T extends typeof schema | typeof feedbackSchema>(
  configSchema: T,
  input: Record<string, string | undefined>,
) {
  const values = Object.fromEntries(
    Object.keys(configSchema.shape).map((name) => {
      const value = input[name]
      return [name, value?.trim() ? value : undefined]
    }),
  )
  const parsed = configSchema.safeParse(values) as z.ZodSafeParseResult<z.output<T>>
  if (!parsed.success) {
    return {
      configured: false as const,
      fields: [...new Set(parsed.error.issues.map((issue) => String(issue.path[0])))],
    }
  }
  const settings = parsed.data
  const activeVersion = settings.TOKEN_ENCRYPTION_KEY_VERSION
  const prior = settings.TOKEN_ENCRYPTION_PREVIOUS_KEYS ?? {}
  if (Object.hasOwn(prior, activeVersion)) {
    return { configured: false as const, fields: ['TOKEN_ENCRYPTION_PREVIOUS_KEYS'] }
  }
  const tokenCipher = createTokenCipher(activeVersion, {
    ...prior,
    [activeVersion]: settings.TOKEN_ENCRYPTION_KEY,
  })
  return { configured: true as const, settings, tokenCipher }
}

export function readMetaConfig(input: Record<string, string | undefined>) {
  return readConfig(schema, input)
}

export const metaConfig = readMetaConfig(env)
export const sheetFeedbackConfig = readConfig(feedbackSchema, env)
