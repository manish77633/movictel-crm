import Link from 'next/link'
import { Suspense } from 'react'
import { DeletionConfirmation } from './confirmation'

export default function DataDeletionInstructions() {
  return (
    <main className="account">
      <section className="surface">
        <h1>Data Deletion Instructions</h1>
        <Suspense fallback={null}>
          <DeletionConfirmation />
        </Suspense>
        <p>
          Contact the organization that collected your lead information and ask its CRM
          administrator to process your deletion request. Provide the form or campaign name, if
          known, and enough information for the administrator to identify your record.
        </p>
        <p>
          If you connected Facebook, you can disconnect it from Meta Lead Ads in the CRM or remove
          the app in Facebook settings. Disconnecting stops future imports. Contact your
          administrator about existing CRM records.
        </p>
        <Link href="/privacy">Privacy Policy</Link>
      </section>
    </main>
  )
}
