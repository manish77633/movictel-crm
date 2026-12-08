import Link from 'next/link'

export default function PrivacyPolicy() {
  return (
    <main className="account">
      <section className="surface">
        <h1>Privacy Policy</h1>
        <p>
          Movictel CRM stores account information and the lead records your organization brings into
          its workspace.
        </p>
        <h2>Meta Lead Ads</h2>
        <p>
          Connecting Facebook lets the CRM read authorized Pages and forms. When a mapped form
          receives a lead, the CRM stores the submitted contact information and the associated form
          and campaign details so authorized workspace members can work the lead.
        </p>
        <p>
          A configured Conversions API integration can send eligible lead and stage events to the
          organization’s Meta dataset. The CRM sends the Meta lead identifier and, when available,
          hashed email and phone values. Access to CRM records is governed by workspace roles.
        </p>
        <h2>Access and deletion requests</h2>
        <p>
          Contact the organization that operates your CRM workspace to ask about its data retention,
          request access or correction, or request deletion of lead information.
        </p>
        <Link href="/data-deletion">Data deletion instructions</Link>
      </section>
    </main>
  )
}
