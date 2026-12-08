import pino from 'pino'
import { env } from './config.js'

export const log = pino({
  level: env.LOG_LEVEL || 'info',
  redact: {
    paths: [
      'authorization',
      'cookie',
      'password',
      'accessToken',
      'access_token',
      'signed_request',
      'encryptedUserToken',
      'encryptedPageToken',
      'encryptedAccessToken',
      'req.headers.authorization',
      'req.headers.cookie',
      'req.body',
      'res.headers["set-cookie"]',
    ],
    remove: true,
  },
})
