import { useState, type FormEvent } from 'react'

export type AnswerValue = string | string[]

export interface QuestionView {
  id: string
  text: string
  type: 'single' | 'multi' | 'text'
  options: { id: string; label: string }[]
}

export interface IntakeView {
  question: QuestionView | null
  answered: { question: QuestionView; value: AnswerValue }[]
  content: { id: string; title: string; body: string }[]
}

interface Props {
  view: IntakeView
  busy: boolean
  /** Resolves true when the answer was accepted. */
  onAnswer: (questionId: string, value: AnswerValue) => Promise<boolean>
}

const labelFor = (q: QuestionView, value: AnswerValue) =>
  q.type === 'text' ? value : [value].flat().map((v) => q.options.find((o) => o.id === v)?.label ?? v).join(', ')

/** The adaptive questions. Used by the student app and by the admin's Simulate panel, so both show the same thing. */
export default function Intake({ view, busy, onAnswer }: Props) {
  const [editing, setEditing] = useState<string | null>(null)
  const edited = view.answered.find((a) => a.question.id === editing)
  const question = edited?.question ?? view.question

  const submit = async (value: AnswerValue) => {
    if (question && (await onAnswer(question.id, value))) setEditing(null)
  }

  return (
    <div className="intake">
      {question
        ? <QuestionForm key={question.id} question={question} initial={edited?.value} busy={busy} onSubmit={(v) => void submit(v)} onCancel={edited && (() => setEditing(null))} />
        : <h1>You are all set</h1>}
      {view.content.map((c) => <section key={c.id} className="content-block"><b>{c.title}</b><p>{c.body}</p></section>)}
      {view.answered.length > 0 && (
        <>
          <h2>Your answers</h2>
          <ul className="answers">
            {view.answered.map((a) => (
              <li key={a.question.id}>
                <div><span className="muted">{a.question.text}</span><br />{labelFor(a.question, a.value)}</div>
                <button className="btn ghost" disabled={busy} aria-label={`Change: ${a.question.text}`} onClick={() => setEditing(a.question.id)}>Change</button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

interface FormProps {
  question: QuestionView
  initial?: AnswerValue
  busy: boolean
  onSubmit: (value: AnswerValue) => void
  onCancel?: () => void
}

function QuestionForm({ question, initial, busy, onSubmit, onCancel }: FormProps) {
  const [chosen, setChosen] = useState<string[]>(question.type === 'text' ? [] : [initial ?? []].flat())
  const [text, setText] = useState(question.type === 'text' && typeof initial === 'string' ? initial : '')
  const ready = question.type === 'text' ? text.trim() !== '' : chosen.length > 0

  const submit = (e: FormEvent) => {
    e.preventDefault()
    onSubmit(question.type === 'text' ? text : question.type === 'multi' ? chosen : chosen[0]!)
  }
  const toggle = (id: string) =>
    setChosen(question.type === 'single' ? [id] : chosen.includes(id) ? chosen.filter((c) => c !== id) : [...chosen, id])

  return (
    <form onSubmit={submit}>
      <fieldset>
        <legend>{question.text}</legend>
        {question.type === 'text'
          ? <textarea aria-label={question.text} rows={3} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} />
          : question.options.map((o) => (
            <label key={o.id} className="option">
              <input type={question.type === 'single' ? 'radio' : 'checkbox'} name={question.id} checked={chosen.includes(o.id)} onChange={() => toggle(o.id)} />
              {o.label}
            </label>
          ))}
      </fieldset>
      <div className="row">
        <button className="btn" disabled={busy || !ready}>{busy ? 'Saving...' : onCancel ? 'Save' : 'Next'}</button>
        {onCancel && <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  )
}
