import type { ReactNode } from 'react'

/** Frame for the public, phone-first pages. */
export function Shell({ children }: { children: ReactNode }) {
  return (
    <main className="public">
      <div className="brand">Alcovia</div>
      <div className="card">{children}</div>
    </main>
  )
}

/** One page for every link that does not work: expired, replaced, mistyped or unknown. */
export function LinkExpired() {
  return (
    <Shell>
      <h1>This link is no longer valid</h1>
      <p>It may have expired or been replaced by a newer one. Please use the link in our most recent message, or contact your Alcovia counsellor for a new one.</p>
    </Shell>
  )
}
