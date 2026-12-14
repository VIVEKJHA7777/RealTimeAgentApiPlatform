import { AlertTriangle, CircleCheck, CircleX, KeyRound, Loader2, Plus, Users, X } from 'lucide-react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { Link, useBlocker, useNavigate } from 'react-router'
import { toast } from 'sonner'
import { useApiPage } from '@/components/apis/api-page/context'
import { CopyButton } from '@/components/CopyButton'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { agentsApi, ApiError, tokensApi, userLoginApi } from '@/lib/api'
import type { ErrorDetail, MemberSource, TestConnectionResult, TryTokenResult, UserLoginState } from '@/lib/api-types'
import { formatRelativeTime } from '@/lib/format'
import { useRequest } from '@/lib/use-request'
import { useTokens } from '@/lib/use-tokens'
import {
  applyTest,
  clientIdProblem,
  draftFrom,
  type LoginDraft,
  saveBlockers,
  sameLogin,
  studioValues,
  toLoginInput,
  withBrandstore,
} from '@/lib/user-login'
import { TESTER_CLIENT } from '@/lib/test-signin'
import { cn } from '@/lib/utils'
import { TestSignIn } from './TestSignIn'

const NONE = '__none__'
const MODES = [
  { value: 'either', label: "A person's token OR a service token", hint: 'Either one works (as before). A person gets their own values; a service token gets the public ones.' },
  { value: 'both', label: "A person's token AND the service token", hint: 'Every call must carry both: X-Api-Key with this API\'s token, and Authorization: Bearer with the person\'s. Both are checked.' },
  { value: 'user_only', label: "Only a person's token", hint: 'Service tokens are refused: only signed-in people get answers.' },
] as const
const CLAIMS = [
  { value: 'email', label: 'email', hint: 'readable in member files (recommended)' },
  { value: 'sub', label: 'sub', hint: "the provider's user id" },
  { value: 'preferred_username', label: 'username', hint: 'preferred_username' },
] as const

// The API page's Login tab (Phase 9, task 9.7): the API's user login (which identity provider's tokens /v1
// accepts, and who the person is) + the member files that personalize answers. Replaces the command
// docs/tools/set-user-login.mjs (D9-14). Saving switches the Jivox contracts' credential (9.6).
export function LoginTab() {
  const { organization, api, refresh } = useApiPage()
  const brandSlug = organization.slug
  const navigate = useNavigate()
  const loaded = useRequest(`user-login:${brandSlug}/${api.slug}`, () => userLoginApi.get(brandSlug, api.slug))
  const agents = useRequest(`agents:${brandSlug}/${api.slug}`, () => agentsApi.list(brandSlug, api.slug))
  const tokens = useTokens(brandSlug, api.slug)
  const serviceStyle = tokens.data?.authHeader ?? api.authHeader
  const [switchingStyle, setSwitchingStyle] = useState(false)
  async function switchToApiKey() {
    setSwitchingStyle(true)
    try {
      await tokensApi.setAuthHeader(brandSlug, api.slug, 'x-api-key')
      await Promise.all([tokens.refresh(), refresh()])
      toast.success('The service token is now sent as "X-Api-Key: <token>". Update it in Studio if Jivox already uses it.')
    } catch (err) {
      if (!(err instanceof ApiError)) throw err
      toast.error(err.message)
    } finally {
      setSwitchingStyle(false)
    }
  }
  const [base, setBase] = useState<UserLoginState | null>(null)
  const [draft, setDraft] = useState<LoginDraft | null>(null)
  const [test, setTest] = useState<{ url: string; result: TestConnectionResult } | null>(null)
  const [testing, setTesting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [problems, setProblems] = useState<ErrorDetail[]>([])
  const [conflict, setConflict] = useState(false)
  const autoTested = useRef(false)

  // The first load (and "Reload" after a conflict) becomes the form; later refetches don't overwrite edits.
  useEffect(() => {
    if (loaded.data && !base) {
      setBase(loaded.data)
      setDraft(draftFrom(loaded.data.userLogin))
    }
  }, [loaded.data, base])

  async function runTest(url: string, quiet = false) {
    const discoveryUrl = url.trim()
    if (!discoveryUrl) return
    setTesting(true)
    try {
      const result = await userLoginApi.testConnection(brandSlug, api.slug, { discoveryUrl, requiredScope: draft?.requiredScope })
      setTest({ url: discoveryUrl, result })
      if (result.ok) setDraft((d) => (d ? applyTest(d, result) : d))
      else if (!quiet) toast.error('Test connection failed: see why below')
    } catch (err) {
      if (!(err instanceof ApiError)) throw err
      if (!quiet) toast.error(err.details[0]?.message ?? err.message)
    } finally {
      setTesting(false)
    }
  }
  // Saved settings: test once on opening, so the issuer check and the values for Studio are shown.
  useEffect(() => {
    const url = base?.userLogin.discoveryUrl
    if (url && !autoTested.current) {
      autoTested.current = true
      void runTest(url, true)
    }
  }, [base])

  const saved = base ? draftFrom(base.userLogin) : null
  const dirty = !!draft && !!saved && !sameLogin(draft, saved)
  const blockers = draft && saved ? saveBlockers(draft, saved, test?.result.ok ? test.url : null) : []

  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname)
  useEffect(() => {
    if (!dirty) return
    const stop = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', stop)
    return () => window.removeEventListener('beforeunload', stop)
  }, [dirty])

  if (loaded.error && !base) {
    return <p className="rounded-2xl border p-6 text-sm text-destructive">Couldn't load the login settings: {loaded.error.message}</p>
  }
  if (!base || !draft || !saved) {
    return (
      <div className="flex flex-col gap-4" role="status" aria-label="Loading the login settings">
        <Skeleton className="h-24 rounded-2xl" />
        <Skeleton className="h-48 rounded-2xl" />
        <Skeleton className="h-40 rounded-2xl" />
      </div>
    )
  }

  const set = (patch: Partial<LoginDraft>) => {
    setDraft({ ...draft, ...patch })
    setProblems([])
  }
  const agentCount = agents.data?.agents.length ?? 0
  // the contract changes when login switches, or when "both" (one more header) comes or goes
  const switching = draft.enabled !== saved.enabled || (draft.enabled && (draft.tokenMode === 'both') !== (saved.tokenMode === 'both'))
  const fieldProblem = (field: string) => problems.filter((p) => p.field === field).map((p) => p.message)
  const otherProblems = problems.filter((p) => !['discoveryUrl', 'issuer', 'jwksUrl', 'audience', 'requiredScope', 'allowedClients', 'memberProfileSourceId', 'memberOffersSourceId'].includes(p.field ?? ''))

  async function save() {
    if (!draft || !base || saving || blockers.length) return
    setSaving(true)
    try {
      const state = await userLoginApi.save(brandSlug, api.slug, toLoginInput(draft, base.userLogin.version))
      setBase(state)
      setDraft(draftFrom(state.userLogin))
      setProblems([])
      toast.success(`Login settings saved (version ${state.userLogin.version})`)
      if (switching && agentCount > 0) {
        toast.warning(
          `The contract of ${agentCount === 1 ? 'your Jivox agent' : `your ${agentCount} Jivox agents`} now says credential "${state.userLogin.enabled ? 'user' : 'service'}". Copy it again from the Jivox tab.`,
          { duration: 12_000, action: { label: 'Open Jivox tab', onClick: () => navigate(`/brands/${brandSlug}/apis/${api.slug}/jivox`) } },
        )
      }
      void loaded.refresh()
    } catch (err) {
      if (!(err instanceof ApiError)) throw err
      if (err.code === 'USER_LOGIN_CHANGED') setConflict(true)
      else if (err.code === 'API_NOT_FOUND') {
        toast.error('This API was deleted in the meantime.')
        navigate(`/brands/${brandSlug}`, { replace: true })
      } else {
        setProblems(err.details.length ? err.details : [{ field: '', message: err.message }])
        toast.error(err.message)
      }
    } finally {
      setSaving(false)
    }
  }

  function reloadLatest() {
    setConflict(false)
    setBase(null)
    setDraft(null)
    setProblems([])
    autoTested.current = false
    void loaded.refresh()
  }

  const profiles = base.memberSources.filter((m) => m.role === 'member_profile')
  const offers = base.memberSources.filter((m) => m.role === 'member_offers')
  const studio = studioValues(test?.result ?? null, draft)
  const testIsCurrent = test && test.url === (draft.discoveryUrl ?? '').trim()

  return (
    <div className="flex flex-col gap-4 pb-20">
      {/* ── The switch ── */}
      <Card>
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 id="login-heading" className="font-semibold">User login</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">
              {draft.enabled
                ? `ON: /v1 accepts a signed-in person's token and answers with their own values. ${draft.tokenMode === 'either' ? 'Service tokens keep working.' : draft.tokenMode === 'both' ? 'Every call also needs the service token.' : 'Service tokens are refused.'}`
                : 'OFF: /v1 accepts only service tokens and answers everyone the same.'}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={draft.enabled}
            aria-labelledby="login-heading"
            onClick={() => set({ enabled: !draft.enabled })}
            className={cn(
              'relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
              draft.enabled ? 'bg-emerald-600' : 'bg-muted-foreground/30',
            )}
          >
            <span className={cn('inline-block size-5 rounded-full bg-white shadow transition-transform', draft.enabled ? 'translate-x-5.5' : 'translate-x-0.5')} />
          </button>
          <span aria-hidden="true" className={cn('w-7 pt-0.5 text-sm font-medium', draft.enabled ? 'text-emerald-700 dark:text-emerald-400' : 'text-muted-foreground')}>{draft.enabled ? 'On' : 'Off'}</span>
        </div>
        {draft.enabled && (
          <div className="mt-4 border-t pt-3">
            <p id="login-mode" className="text-sm font-medium">Which tokens /v1 needs</p>
            <RadioGroup aria-labelledby="login-mode" value={draft.tokenMode} onValueChange={(v) => set({ tokenMode: v as LoginDraft['tokenMode'] })} className="mt-2 gap-2">
              {MODES.map((m) => (
                <label key={m.value} className="flex cursor-pointer items-start gap-2 text-sm">
                  <RadioGroupItem value={m.value} className="mt-0.5" />
                  <span><span className="font-medium">{m.label}</span><span className="block text-xs text-muted-foreground">{m.hint}</span></span>
                </label>
              ))}
            </RadioGroup>
            {draft.tokenMode === 'both' && serviceStyle === 'bearer' && (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-amber-700 dark:text-amber-400">
                <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1">This API sends its service token as "Authorization: Bearer", the same header as the person's token. "Both" needs the service token in X-Api-Key.</span>
                <Button size="sm" variant="outline" onClick={switchToApiKey} disabled={switchingStyle}>
                  {switchingStyle && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
                  Switch to X-Api-Key
                </Button>
              </div>
            )}
          </div>
        )}
        {switching && agentCount > 0 && (
          <p className="mt-3 flex gap-2 text-sm text-amber-700 dark:text-amber-400">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            Saving changes the contract of {agentCount === 1 ? '1 Jivox agent' : `${agentCount} Jivox agents`} ({draft.enabled !== saved.enabled ? `credential ${saved.enabled ? 'user → service' : 'service → user'}` : draft.tokenMode === 'both' ? 'the service header is added' : 'the service header is removed'}). Copy it again from the Jivox tab.
          </p>
        )}
        {base.userLogin.updatedAt && (
          <p className="mt-2 text-xs text-muted-foreground">Saved {formatRelativeTime(base.userLogin.updatedAt)} · version {base.userLogin.version}</p>
        )}
      </Card>

      {/* ── Identity provider ── */}
      <Card title="Identity provider" icon={<KeyRound className="size-4" aria-hidden="true" />}>
        <label htmlFor="login-discovery" className="text-sm font-medium">Discovery address</label>
        <div className="mt-1.5 flex flex-col gap-2 sm:flex-row">
          <Input
            id="login-discovery"
            value={draft.discoveryUrl ?? ''}
            onChange={(e) => set({ discoveryUrl: e.target.value })}
            placeholder="https://…/realms/brandstore/.well-known/openid-configuration"
            className="font-mono text-[13px]"
            aria-invalid={fieldProblem('discoveryUrl').length > 0}
          />
          <Button variant="outline" disabled={testing || !(draft.discoveryUrl ?? '').trim()} onClick={() => runTest(draft.discoveryUrl ?? '')} className="shrink-0">
            {testing && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
            Test connection
          </Button>
        </div>
        <FieldErrors messages={fieldProblem('discoveryUrl')} />
        <button type="button" onClick={() => set(withBrandstore(draft))} className="mt-2 text-xs font-medium text-primary hover:underline">
          Use the BrandStore Keycloak
        </button>
        <div aria-live="polite" className="mt-3 text-sm">
          {testing && <p className="text-muted-foreground">Checking… a sleeping free server can take up to a minute to wake up.</p>}
          {!testing && test && <TestResult result={test.result} stale={!testIsCurrent} />}
          {!testing && !test && draft.issuer && <p className="text-muted-foreground">Issuer <code className="font-mono text-xs break-all">{draft.issuer}</code></p>}
        </div>
      </Card>

      {/* ── Token rules ── */}
      <Card title="Which tokens are accepted">
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField id="login-audience" label="Audience" hint="The token's aud must include it" value={draft.audience} onChange={(audience) => set({ audience })} placeholder="brandstore-api" errors={fieldProblem('audience')} />
          <TextField id="login-scope" label="Required scope" hint="Missing → 403" value={draft.requiredScope} onChange={(requiredScope) => set({ requiredScope })} placeholder="loyalty.read" errors={fieldProblem('requiredScope')} />
          <ClientChips clients={draft.allowedClients} onChange={(allowedClients) => set({ allowedClients })} errors={fieldProblem('allowedClients')} />
          <div>
            <p id="login-claim" className="text-sm font-medium">Who the person is</p>
            <RadioGroup aria-labelledby="login-claim" value={draft.userClaim} onValueChange={(v) => set({ userClaim: v as LoginDraft['userClaim'] })} className="mt-2 gap-1.5">
              {CLAIMS.map((c) => (
                <label key={c.value} className="flex cursor-pointer items-center gap-2 text-sm">
                  <RadioGroupItem value={c.value} />
                  <span className="font-mono text-[13px]">{c.label}</span>
                  <span className="text-xs text-muted-foreground">{c.hint}</span>
                </label>
              ))}
            </RadioGroup>
          </div>
        </div>
      </Card>

      {/* ── Member files ── */}
      <Card title="Member files (personal values)" icon={<Users className="size-4" aria-hidden="true" />}>
        <div className="grid gap-4 sm:grid-cols-2">
          <FilePicker id="login-profile" label="Member profile" files={profiles} value={draft.memberProfileSourceId} onChange={(memberProfileSourceId) => set({ memberProfileSourceId })} errors={fieldProblem('memberProfileSourceId')} unit={['person', 'people']} />
          <FilePicker id="login-offers" label="Member offers" files={offers} value={draft.memberOffersSourceId} onChange={(memberOffersSourceId) => set({ memberOffersSourceId })} errors={fieldProblem('memberOffersSourceId')} unit={['row', 'rows']} />
        </div>
        <p className="mt-3 text-xs text-muted-foreground">
          <Link to={`/brands/${brandSlug}?upload=member_profile`} className="font-medium text-primary hover:underline">Upload a member file</Link> (on the brand page), then mark fields on the{' '}
          <Link to={`/brands/${brandSlug}/apis/${api.slug}/design`} className="font-medium text-primary hover:underline">Design tab</Link> ("Personal value").
        </p>
      </Card>

      {/* ── For Jivox Studio ── */}
      <Card title="Paste into Jivox Studio" hint="Your app's OAuth settings in Studio. Then press Test login there.">
        {studio.length === 0 ? (
          <p className="text-sm text-muted-foreground">Shown after a successful Test connection.</p>
        ) : (
          <dl className="divide-y text-sm">
            {studio.map((v) => (
              <div key={v.label} className="flex flex-col gap-1 py-2 sm:flex-row sm:items-center sm:gap-3">
                <dt className="w-36 shrink-0 text-muted-foreground">{v.label}</dt>
                <dd className="flex min-w-0 flex-1 items-center gap-2">
                  <code className="min-w-0 flex-1 font-mono text-xs break-all">{v.value}</code>
                  <CopyButton value={v.value} label={`Copy ${v.label}`} />
                </dd>
              </div>
            ))}
          </dl>
        )}
      </Card>

      {/* ── Sign in as a test user (9.7e) ── */}
      <TestSignIn
        brandSlug={brandSlug}
        apiSlug={api.slug}
        saved={base.userLogin}
        test={test && test.result.ok && test.url === (base.userLogin.discoveryUrl ?? '').trim() ? test.result : null}
        draftHasTester={draft.allowedClients.includes(TESTER_CLIENT)}
        onAllowTester={() => set({ allowedClients: [...draft.allowedClients, TESTER_CLIENT] })}
        tokens={tokens.data?.tokens ?? []}
        serviceStyle={serviceStyle}
      />

      {/* ── Try a token (9.7b) ── */}
      <TryToken brandSlug={brandSlug} apiSlug={api.slug} saved={!!base.userLogin.issuer && !!base.userLogin.jwksUrl} dirty={dirty} />

      {otherProblems.length > 0 && (
        <div role="alert" className="rounded-2xl border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive">
          <p className="font-medium">Not saved</p>
          <ul className="mt-1 list-disc pl-5">{otherProblems.map((p, i) => <li key={i}>{p.message}</li>)}</ul>
          {problems.some((p) => /design/i.test(p.message)) && (
            <Link to={`/brands/${brandSlug}/apis/${api.slug}/design`} className="mt-2 inline-block font-medium underline">Open the Design tab</Link>
          )}
        </div>
      )}

      {/* ── Save bar ── */}
      <div className="sticky bottom-0 z-10 -mx-4 flex flex-wrap items-center gap-2 border-t bg-background/95 px-4 py-3 backdrop-blur sm:mx-0 sm:rounded-2xl sm:border">
        <span className="min-w-0 flex-1 text-sm text-muted-foreground">
          {saving ? 'Saving…' : blockers[0] ?? (dirty ? 'Unsaved changes' : base.userLogin.version > 0 ? 'Saved' : 'Not saved yet')}
        </span>
        {dirty && <Button variant="ghost" onClick={() => { setDraft(saved); setProblems([]) }} disabled={saving}>Discard</Button>}
        <Button onClick={save} disabled={!dirty || saving || blockers.length > 0}>
          {saving && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
          Save
        </Button>
      </div>

      <AlertDialog open={conflict} onOpenChange={setConflict}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Someone saved these settings</AlertDialogTitle>
            <AlertDialogDescription>They were saved after you opened this tab. Reload to see the latest; your changes here are lost.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction onClick={reloadLatest}>Reload</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={blocker.state === 'blocked'}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Leave without saving?</AlertDialogTitle>
            <AlertDialogDescription>Your login changes aren't saved. If you leave now, they're lost.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => blocker.reset?.()}>Stay</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => blocker.proceed?.()}>Leave</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function Card({ title, hint, icon, children }: { title?: string; hint?: string; icon?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-2xl border bg-background p-4 sm:p-5">
      {title && (
        <div className="mb-3">
          <h2 className="flex items-center gap-2 font-semibold">{icon}{title}</h2>
          {hint && <p className="mt-0.5 text-sm text-muted-foreground">{hint}</p>}
        </div>
      )}
      {children}
    </section>
  )
}

function FieldErrors({ messages }: { messages: string[] }) {
  if (!messages.length) return null
  return <ul className="mt-1 text-xs text-destructive">{messages.map((m, i) => <li key={i}>{m}</li>)}</ul>
}

function TestResult({ result, stale }: { result: TestConnectionResult; stale: boolean }) {
  return (
    <div className={cn('flex flex-col gap-1', stale && 'opacity-60')}>
      {stale && <p className="text-xs text-muted-foreground">For an earlier address: press Test connection again.</p>}
      <p className="flex flex-wrap gap-x-4 gap-y-1">
        {result.steps.map((s) => (
          <span key={s.step} className={cn('inline-flex items-center gap-1', s.ok ? 'text-emerald-700 dark:text-emerald-400' : 'text-destructive')}>
            {s.ok ? <CircleCheck className="size-4" aria-hidden="true" /> : <CircleX className="size-4" aria-hidden="true" />}
            {s.step === 'discovery' ? 'Discovery' : 'Signing keys'}
            {s.ok ? ` ${s.ms} ms` : ''}
            {s.ok && s.step === 'keys' && result.found ? ` · ${result.found.rs256Keys} RS256 key${result.found.rs256Keys === 1 ? '' : 's'}` : ''}
          </span>
        ))}
      </p>
      {result.problems.map((p, i) => <p key={`p${i}`} className="text-destructive">{p}</p>)}
      {result.warnings.map((w, i) => <p key={`w${i}`} className="text-amber-700 dark:text-amber-400">{w}</p>)}
      {result.found && <p className="text-muted-foreground">Issuer <code className="font-mono text-xs break-all">{result.found.issuer}</code></p>}
    </div>
  )
}

function TextField(props: { id: string; label: string; hint: string; value: string | null; onChange: (v: string) => void; placeholder: string; errors: string[] }) {
  return (
    <div>
      <label htmlFor={props.id} className="text-sm font-medium">{props.label}</label>
      <Input id={props.id} value={props.value ?? ''} onChange={(e) => props.onChange(e.target.value)} placeholder={props.placeholder} className="mt-1.5 font-mono text-[13px]" aria-invalid={props.errors.length > 0} aria-describedby={`${props.id}-hint`} />
      <p id={`${props.id}-hint`} className="mt-1 text-xs text-muted-foreground">{props.hint}</p>
      <FieldErrors messages={props.errors} />
    </div>
  )
}

function ClientChips({ clients, onChange, errors }: { clients: string[]; onChange: (c: string[]) => void; errors: string[] }) {
  const [text, setText] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const add = () => {
    const p = clientIdProblem(text)
    if (p) return setProblem(p)
    if (clients.length >= 20) return setProblem('At most 20 client ids')
    if (!clients.includes(text.trim())) onChange([...clients, text.trim()])
    setText('')
    setProblem(null)
  }
  return (
    <div>
      <label htmlFor="login-client" className="text-sm font-medium">Allowed clients</label>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        {clients.map((c) => (
          <span key={c} className="inline-flex max-w-full items-center gap-1 rounded-md bg-muted px-2 py-0.5 font-mono text-xs">
            <span className="truncate">{c}</span>
            <button type="button" aria-label={`Remove ${c}`} onClick={() => onChange(clients.filter((x) => x !== c))} className="rounded text-muted-foreground hover:text-foreground">
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </span>
        ))}
      </div>
      <div className="mt-1.5 flex gap-2">
        <Input id="login-client" value={text} onChange={(e) => { setText(e.target.value); setProblem(null) }} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add() } }} placeholder="brandstore-broker" className="font-mono text-[13px]" aria-describedby="login-client-hint" aria-invalid={!!problem} />
        <Button variant="outline" size="sm" onClick={add} className="h-9 shrink-0"><Plus className="size-4" aria-hidden="true" />Add</Button>
      </div>
      <p id="login-client-hint" className="mt-1 text-xs text-muted-foreground">The token's azp must be one of them. None = any client.</p>
      <FieldErrors messages={[...(problem ? [problem] : []), ...errors]} />
    </div>
  )
}

function FilePicker(props: { id: string; label: string; files: MemberSource[]; value: string | null; onChange: (v: string | null) => void; errors: string[]; unit: [string, string] }) {
  const missing = props.value !== null && !props.files.some((f) => f.id === props.value)
  return (
    <div>
      <label htmlFor={props.id} className="text-sm font-medium">{props.label}</label>
      <Select value={props.value ?? NONE} onValueChange={(v) => props.onChange(v === NONE ? null : v)}>
        <SelectTrigger id={props.id} className="mt-1.5 w-full" aria-invalid={props.errors.length > 0 || missing}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE}>None</SelectItem>
          {props.files.map((f) => (
            <SelectItem key={f.id} value={f.id}>
              {f.name} · {f.rowCount.toLocaleString()} {f.rowCount === 1 ? props.unit[0] : props.unit[1]}{f.hasData ? '' : ' (no data yet)'}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {props.files.length === 0 && <p className="mt-1 text-xs text-muted-foreground">No {props.label.toLowerCase()} file in this brand yet.</p>}
      <FieldErrors messages={props.errors} />
    </div>
  )
}

// Paste an access token: the server checks it with the SAVED settings exactly as /v1 would (never stored or logged).
function TryToken({ brandSlug, apiSlug, saved, dirty }: { brandSlug: string; apiSlug: string; saved: boolean; dirty: boolean }) {
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<TryTokenResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  async function check() {
    if (!token.trim()) return setError('Paste a token first')
    setBusy(true)
    setError(null)
    try {
      setResult(await userLoginApi.tryToken(brandSlug, apiSlug, token.trim()))
    } catch (err) {
      if (!(err instanceof ApiError)) throw err
      setResult(null)
      setError(err.details[0]?.message ?? err.message)
    } finally {
      setBusy(false)
    }
  }
  const minutes = result?.expiresAt ? Math.round((new Date(result.expiresAt).getTime() - Date.now()) / 60_000) : null
  return (
    <Card title="Try a token" hint="Paste a signed-in person's access token: it's checked with the saved settings, exactly like /v1 does. It isn't stored.">
      {!saved ? (
        <p className="text-sm text-muted-foreground">Available after the identity provider is saved.</p>
      ) : (
        <>
          <div className="flex flex-col gap-2 sm:flex-row">
            <label htmlFor="login-try" className="sr-only">Access token</label>
            <Input id="login-try" value={token} onChange={(e) => { setToken(e.target.value); setError(null) }} onKeyDown={(e) => { if (e.key === 'Enter') void check() }} placeholder="eyJhbGciOiJSUzI1NiIs…" autoComplete="off" spellCheck={false} className="font-mono text-[13px]" aria-invalid={!!error} />
            <Button variant="outline" onClick={check} disabled={busy} className="shrink-0">
              {busy && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
              Check
            </Button>
          </div>
          {dirty && <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">You have unsaved changes: the check uses the saved settings.</p>}
          <FieldErrors messages={error ? [error] : []} />
          {result && (
            <div aria-live="polite" className="mt-3 flex flex-col gap-1 text-sm">
              <p className={cn('flex items-start gap-1.5 font-medium', result.ok && result.loginEnabled ? 'text-emerald-700 dark:text-emerald-400' : result.ok ? 'text-amber-700 dark:text-amber-400' : 'text-destructive')}>
                {result.ok ? <CircleCheck className="mt-0.5 size-4 shrink-0" aria-hidden="true" /> : <CircleX className="mt-0.5 size-4 shrink-0" aria-hidden="true" />}
                <span>{result.ok ? '' : `/v1 would answer ${result.status}${result.code ? ` ${result.code}` : ''}: `}{result.message}</span>
              </p>
              {result.user && (
                <p>
                  Person <code className="font-mono text-xs break-all">{result.user}</code>
                  {minutes !== null && <span className="text-muted-foreground"> · {minutes > 0 ? `expires in ${minutes} min` : minutes === 0 ? 'expires within a minute' : `expired ${-minutes} min ago`}</span>}
                </p>
              )}
              {result.members && (
                <p className="text-muted-foreground">
                  {result.members.profileChosen ? (result.members.profile ? 'profile row ✓' : 'no profile row') : 'no profile file'} ·{' '}
                  {result.members.offersChosen ? `${result.members.offers.toLocaleString()} offer row${result.members.offers === 1 ? '' : 's'}` : 'no offers file'}
                  {!result.members.profile && result.members.offers === 0 && ': gets the public values'}
                </p>
              )}
              {result.check && (
                <details className="text-xs text-muted-foreground">
                  <summary className="cursor-pointer">What the token says</summary>
                  <dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 font-mono">
                    {Object.entries({ iss: result.check.iss, aud: result.check.aud?.join(', '), azp: result.check.azp, scope: result.check.scope, typ: result.check.typ, alg: result.check.alg, sub: result.check.sub })
                      .filter(([, v]) => v)
                      .map(([k, v]) => (
                        <div key={k} className="contents"><dt>{k}</dt><dd className="break-all">{v}</dd></div>
                      ))}
                  </dl>
                </details>
              )}
            </div>
          )}
        </>
      )}
    </Card>
  )
}
