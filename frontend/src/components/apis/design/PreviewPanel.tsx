import { AlertTriangle, Info, Loader2, RefreshCw, UserRound } from 'lucide-react'
import { useEffect, useState } from 'react'
import { designApi } from '@/lib/api'
import { CopyButton } from '@/components/CopyButton'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { PreviewState } from '@/lib/use-design-checks'
import { problemPath } from '@/lib/design'
import { cn } from '@/lib/utils'

type Props = {
  state: PreviewState | null
  loading: boolean
  ids: string
  onIdsChange: (ids: string) => void
  onReload: () => void
  exampleIds: string[] // real ids of the data, for the placeholder
  className?: string
  // 9.5 "Preview as": shown when the API has member files (value '' = not signed in)
  member?: { brandSlug: string; apiSlug: string; value: string; onChange: (value: string) => void }
}

// "Preview": what Jivox would send and what the API would answer, for the design being edited
// (saved or not) and real rows. Refreshes by itself shortly after every change.
export function PreviewPanel({ state, loading, ids, onIdsChange, onReload, exampleIds, className, member }: Props) {
  return (
    <section aria-labelledby="preview-heading" aria-busy={loading} className={cn('flex min-w-0 flex-col gap-3 rounded-2xl border bg-background p-4 sm:p-5', className)}>
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <h2 id="preview-heading" className="flex items-center gap-2 font-semibold">
            Preview
            {loading && <Loader2 className="size-3.5 animate-spin text-muted-foreground" aria-label="Updating the preview" />}
          </h2>
          <p className="text-xs text-muted-foreground">Real rows · nothing is saved</p>
        </div>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Refresh the preview" onClick={onReload}>
          <RefreshCw />
        </Button>
      </div>

      <div className="grid gap-1">
        <label htmlFor="preview-ids" className="text-xs text-muted-foreground">
          Ids to try (comma-separated; empty = the first 2 rows)
        </label>
        <Input id="preview-ids" value={ids} onChange={(e) => onIdsChange(e.target.value)} placeholder={exampleIds.length > 0 ? exampleIds.join(', ') : 'ID-1, ID-2'} className="font-mono text-[13px]" />
      </div>

      {member && <PreviewAs {...member} found={state?.status === 'ok' ? state.preview.member ?? null : null} />}

      <div className={cn('flex min-w-0 flex-col gap-3 transition-opacity', loading && state && 'opacity-60')}>
        {state === null ? (
          <p className="py-8 text-center text-sm text-muted-foreground">Building the preview…</p>
        ) : state.status === 'invalid' ? (
          <div className="rounded-xl border border-dashed p-4 text-sm">
            <p className="font-medium">
              Fix {state.problems.length} {state.problems.length === 1 ? 'problem' : 'problems'} to see the preview
            </p>
            <ul className="mt-2 flex flex-col gap-1 text-xs text-destructive">
              {state.problems.slice(0, 6).map((p, i) => (
                <li key={i}>
                  <code className="mr-1 rounded bg-destructive/10 px-1">{problemPath(p)}</code>
                  {p.message}
                </li>
              ))}
              {state.problems.length > 6 && <li className="text-muted-foreground">and {state.problems.length - 6} more</li>}
            </ul>
          </div>
        ) : state.status === 'no-data' ? (
          <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">{state.message}</p>
        ) : state.status === 'error' ? (
          <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm">
            <p className="text-destructive">{state.message}</p>
            <Button type="button" variant="outline" size="sm" className="mt-2" onClick={onReload}>
              Try again
            </Button>
          </div>
        ) : (
          <PreviewResult preview={state.preview} />
        )}
      </div>
    </section>
  )
}

function PreviewResult({ preview }: { preview: Extract<PreviewState, { status: 'ok' }>['preview'] }) {
  const { request, response } = preview
  const responseText = JSON.stringify(response, null, 2)
  return (
    <>
      <CodeBlock title="Jivox sends" copy={request.method === 'GET' ? request.url : JSON.stringify(request.body, null, 2)}>
        <span className="font-medium text-primary">{request.method}</span>{' '}
        {request.method === 'GET' ? request.url : `${request.path}\n${JSON.stringify(request.body, null, 2)}`}
      </CodeBlock>
      <CodeBlock title={`Your API answers · ${response.data.length} ${response.data.length === 1 ? 'item' : 'items'}${response.errors.length ? ` · ${response.errors.length} unknown` : ''}`} copy={responseText}>
        {responseText}
      </CodeBlock>
      <p className="text-xs text-muted-foreground">
        Headers: {Object.entries(preview.responseHeaders).map(([k, v]) => `${k}: ${v}`).join(' · ')}
      </p>
      {preview.notes.length > 0 && (
        <ul className="flex flex-col gap-1 rounded-xl bg-muted/50 p-3 text-xs text-muted-foreground" aria-label="Values that weren't sent as written">
          {preview.notes.slice(0, 8).map((note, i) => (
            <li key={i} className="flex gap-1.5">
              <Info className="mt-px size-3.5 shrink-0" aria-hidden="true" />
              <span>
                <span className="font-mono text-foreground">{note.id}</span> · {note.responseKey}:{' '}
                {note.value === null ? 'empty' : <span className="font-mono">"{note.value}"</span>} → {note.used}
              </span>
            </li>
          ))}
          {preview.notes.length > 8 && <li>and {preview.notes.length - 8} more</li>}
        </ul>
      )}
      {preview.warnings.map((warning, i) => (
        <p key={i} className="flex gap-1.5 text-xs text-amber-700 dark:text-amber-400">
          <AlertTriangle className="mt-px size-3.5 shrink-0" aria-hidden="true" />
          {warning}
        </p>
      ))}
    </>
  )
}

function CodeBlock({ title, copy, children }: { title: string; copy: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="mb-1 flex items-center justify-between gap-2">
        <p className="text-xs font-medium text-muted-foreground">{title}</p>
        <CopyButton value={copy} label={`Copy: ${title}`} />
      </div>
      <pre className="max-h-96 overflow-auto rounded-lg bg-muted/50 p-3 font-mono text-xs leading-5 break-all whitespace-pre-wrap">{children}</pre>
    </div>
  )
}

// 9.5: answer as a signed-in member (their email, as their token would say), or not signed in (the public answer).
// The email box suggests the people in the API's member files (the browser's own list: keyboard + phone friendly).
function PreviewAs({ brandSlug, apiSlug, value, onChange, found }: NonNullable<Props['member']> & {
  found: { user: string; filesChosen: boolean; profile: boolean; offers: number } | null
}) {
  const [asMember, setAsMember] = useState(value !== '')
  const [typed, setTyped] = useState(value)
  const [people, setPeople] = useState<string[]>([])
  // suggestions for what's typed (debounced; a prefix of the email)
  useEffect(() => {
    if (!asMember) return
    let stop = false
    const t = setTimeout(() => {
      designApi.members(brandSlug, apiSlug, typed.trim().toLowerCase()).then((r) => !stop && setPeople(r.members), () => !stop && setPeople([]))
    }, 250)
    return () => { stop = true; clearTimeout(t) }
  }, [asMember, typed, brandSlug, apiSlug])
  // the preview follows what's typed (it debounces by itself)
  useEffect(() => { onChange(asMember ? typed : '') }, [asMember, typed]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="grid gap-1.5 rounded-xl border border-violet-500/20 bg-violet-500/5 p-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex items-center gap-1 text-xs font-medium text-violet-700 dark:text-violet-300">
          <UserRound className="size-3.5" aria-hidden="true" />
          Preview as
        </span>
        <div role="radiogroup" aria-label="Preview as" className="inline-flex rounded-lg border bg-background p-0.5 text-xs">
          {[['Not signed in', false], ['A member', true]].map(([label, on]) => (
            <button
              key={String(on)}
              type="button"
              role="radio"
              aria-checked={asMember === on}
              onClick={() => setAsMember(on as boolean)}
              className={cn('rounded-md px-2 py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring/50', asMember === on ? 'bg-violet-500/15 font-medium text-violet-800 dark:text-violet-200' : 'text-muted-foreground hover:text-foreground')}
            >
              {label as string}
            </button>
          ))}
        </div>
      </div>
      {asMember && (
        <>
          <Input
            aria-label="The member's email"
            list="preview-members"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder={people[0] ?? 'anita@brandstore.test'}
            autoComplete="off"
            className="h-8 font-mono text-xs"
          />
          <datalist id="preview-members">
            {people.map((p) => <option key={p} value={p} />)}
          </datalist>
          <p className="text-xs text-muted-foreground" aria-live="polite">
            {!typed.trim()
              ? 'Type an email, or pick one of the people in your member files.'
              : !found
                ? 'Updating…'
                : !found.filesChosen
                  ? "This API's login settings have no member files yet: members get the public answer."
                  : found.profile || found.offers
                    ? `${found.user}: ${found.profile ? 'profile row ✓' : 'no profile row'} · ${found.offers} offer ${found.offers === 1 ? 'row' : 'rows'} for these ids`
                    : `${found.user} has no member rows: the public values (as /v1 would answer).`}
          </p>
        </>
      )}
    </div>
  )
}
