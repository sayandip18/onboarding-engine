import { useState } from 'react'
import { api } from './api.ts'
import { useAction } from './hooks.ts'

const PAYMENT_RESULT: Record<string, string> = {
  started: 'Payment received, onboarding started',
  duplicate: 'Same payment event again: ignored',
  already_onboarding: 'Already onboarding: ignored',
}

/** The two ways onboarding starts. Once started, the payment stays available to show that a repeat is ignored. */
export default function StartButtons({ studentId, started = false, onDone }: { studentId: number; started?: boolean; onDone: () => void }) {
  const { busy, message, run } = useAction(onDone)
  // One key per button, so a double click is one grant (DESIGN s4.1).
  const [idempotencyKey] = useState(() => crypto.randomUUID())
  return (
    <span className="row" style={{ alignItems: 'center' }}>
      <button className={started ? 'btn ghost' : 'btn'} disabled={busy} title="Sends a signed Razorpay webhook. Click again to see the duplicate being ignored." onClick={() => void run(() => api('/admin/demo/payment', { method: 'POST', body: { studentId } }), (r) => {
        const { status } = r as { status: string }
        return PAYMENT_RESULT[status] ?? status
      })}>Simulate payment</button>
      {!started && <button className="btn ghost" disabled={busy} onClick={() => void run(() => api('/admin/trials', { method: 'POST', body: { studentId, idempotencyKey } }), 'Trial granted')}>Grant trial</button>}
      {message && <span className={message.ok ? 'muted' : 'err'} role="status">{message.text}</span>}
    </span>
  )
}
