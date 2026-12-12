import type { Metadata } from 'next'
import localFont from 'next/font/local'
import { GeistSans } from 'geist/font/sans'
import './styles.css'
import './workspace-theme.css'
const inter = localFont({
  src: './fonts/inter.woff2',
  variable: '--font-inter',
  weight: '400 800',
  display: 'swap',
})
const jakarta = localFont({
  src: './fonts/plus-jakarta-sans.woff2',
  variable: '--font-jakarta',
  weight: '400 800',
  display: 'swap',
})
export const metadata: Metadata = {
  title: 'movictel-crm',
  description: 'Import Google Sheets leads and manage client workspaces.',
}
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={inter.variable + ' ' + jakarta.variable + ' ' + GeistSans.variable}>
      <body>{children}</body>
    </html>
  )
}
