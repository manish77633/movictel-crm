import { lookup } from 'node:dns/promises'
import nodemailer, { type SendMailOptions } from 'nodemailer'

export function createSmtpTransport(settings: {
  host: string
  port: number
  user: string
  password: string
}) {
  const options = {
    host: settings.host,
    port: settings.port,
    secure: settings.port === 465,
    requireTLS: settings.port !== 465,
    auth: { user: settings.user, pass: settings.password },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  }
  let transport = nodemailer.createTransport(options)
  let usingSystemDns = false

  async function connect<T>(action: (current: typeof transport) => Promise<T>) {
    try {
      return await action(transport)
    } catch (error) {
      if (usingSystemDns || (error as { code?: string }).code !== 'EDNS') throw error

      // EDNS happens before SMTP connects, so this retry cannot duplicate a delivery.
      const { address } = await lookup(settings.host)
      transport.close()
      transport = nodemailer.createTransport({
        ...options,
        host: address,
        tls: { servername: settings.host },
      })
      usingSystemDns = true
      return action(transport)
    }
  }

  return {
    sendMail: (message: SendMailOptions) => connect((current) => current.sendMail(message)),
    verify: () => connect((current) => current.verify()),
    close: () => transport.close(),
  }
}
