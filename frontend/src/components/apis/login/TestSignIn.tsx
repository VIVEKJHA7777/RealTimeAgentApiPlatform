import { AlertTriangle, CircleCheck, CircleX, Loader2, LogIn, Play, UserCheck } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { CopyButton } from '@/components/CopyButton'
import { Button } from '@/components/ui/button'
import { testingApi, tokensApi } from '@/lib/api'
import type { TestConnectionResult, TokenInfo, TryResult, UserLoginSettings } from '@/lib/api-types'
import { authorizeUrl, bothImpossible, compareAnswers, curlFor, defaultChoice, type Diff, exchangeCode, headersFor, type SendChoice, pkcePair, readToken, savePending, scopesFor, SIGNIN_MESSAGE, SIGNIN_PATH, takeHandedToken, takePending, TESTER_CLIENT } from '@/lib/test-signin'
import { cn } from '@/lib/utils'

type Call = { status: number; ok: boolean; message: string | null; diffs: Diff[] }

// Task 9.7e: sign a test user in on the real Keycloak page (public client api-platform-tester, PKCE), then call /v1
// with their token and compare with the not-signed-in answer. The token lives only in this component's memory.
export function TestSignIn(props: {
  brandSlug: string
  apiSlug: string
  saved: UserLoginSettings
  test: TestConnectionResult | null // the last successful test of the SAVED discovery address
  draftHasTester: boolean
  onAllowTester: () => void
  tokens: TokenInfo[] // this API's service tokens (to send one too)
  serviceStyle: 'x-api-key' | 'bearer'
}) {
  const { brandSlug, apiSlug, saved, test } = props
  const [token, setToken] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [tried, setTried] = useState<TryResult | null>(null)
  const [call, setCall] = useState<Call | null>(null)
  const [calling, setCalling] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const pending = useRef<{ verifier: string; state: string; redirectUri: string } | null>(null)
  // what "Call /v1 now" and the curl send (2026-12-14): the person's token, the service token, or both
  const [choice, setChoice] = useState<SendChoice>(() => defaultChoice(saved.tokenMode))
  const usable = props.tokens.filter((t) => t.state === 'active' && t.canShow)
  const [serviceId, setServiceId] = useState<string | null>(null)
  const [serviceValue, setServiceValue] = useState<{ id: string; token: string } | null>(null)
  const chosenService = usable.find((t) => t.id === serviceId) ?? usable[0] ?? null
  useEffect(() => { setChoice(defaultChoice(saved.tokenMode)) }, [saved.tokenMode])
  // the service token's value is fetched only when it's sent (owner-only endpoint, like the Test tab)
  useEffect(() => {
    if (choice === 'person' || !chosenService || serviceValue?.id === chosenService.id) return
    tokensApi.reveal(brandSlug, apiSlug, chosenService.id).then((r) => setServiceValue({ id: chosenService.id, token: r.token }), () => setServiceValue(null))
  }, [choice, chosenService, serviceValue, brandSlug, apiSlug])
  const service = serviceValue && chosenService && serviceValue.id === chosenService.id ? serviceValue.token : null
  const headers = headersFor(choice, token, service, props.serviceStyle)
  const endpoints = test?.ok && test.found?.authorizationEndpoint && test.found.tokenEndpoint ? { auth: test.found.authorizationEndpoint, token: test.found.tokenEndpoint } : null
  const testerAllowed = saved.allowedClients.length === 0 || saved.allowedClients.includes(TESTER_CLIENT)

  // back from a same-tab sign-in: the return page left the token for us (once)
  useEffect(() => {
    const handed = takeHandedToken()
    if (!handed) return
    setToken(handed)
    void testingApi.tryIt(brandSlug, apiSlug).then(setTried, () => setTried(null))
  }, [brandSlug, apiSlug])

  // the sign-in window hands the code back (same origin only, and only for the sign-in we started)
  useEffect(() => {
    async function onMessage(e: MessageEvent) {
      if (e.origin !== window.location.origin || e.data?.type !== SIGNIN_MESSAGE) return
      const p = pending.current
      if (!p || e.data.state !== p.state) return
      pending.current = null
      takePending() // the pop-up finished it: drop the same-tab copy
      if (e.data.error || !e.data.code) {
        setBusy(false)
        setError(`Keycloak: ${e.data.error ?? 'no code came back'}`)
        return
      }
      try {
        const t = await exchangeCode(endpoints!.token, { code: e.data.code, verifier: p.verifier, redirectUri: p.redirectUri })
        setToken(t)
        setCall(null)
        setTried(await testingApi.tryIt(brandSlug, apiSlug).catch(() => null))
      } catch (err) {
        setError(`Couldn't get the token: ${(err as Error).message}`)
      } finally {
        setBusy(false)
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [brandSlug, apiSlug, endpoints])

  // the countdown
  useEffect(() => {
    if (!token) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [token])

  async function signIn() {
    if (!endpoints) return
    setError(null)
    const pair = await pkcePair()
    const redirectUri = `${window.location.origin}${SIGNIN_PATH}`
    pending.current = { verifier: pair.verifier, state: pair.state, redirectUri }
    savePending({ ...pending.current, tokenEndpoint: endpoints.token, returnTo: window.location.pathname })
    const win = window.open(authorizeUrl(endpoints.auth, { ...pair, redirectUri, scope: scopesFor(saved.requiredScope) }), 'test-signin', 'popup,width=480,height=680')
    if (!win) {
      // pop-ups blocked: sign in in this tab instead (the return page brings you back here)
      window.location.assign(authorizeUrl(endpoints.auth, { ...pair, redirectUri, scope: scopesFor(saved.requiredScope) }))
      return
    }
    setBusy(true)
    // closed without signing in → stop waiting
    const watch = setInterval(() => {
      if (win.closed) {
        clearInterval(watch)
        setTimeout(() => { if (pending.current?.state === pair.state) { pending.current = null; setBusy(false) } }, 500)
      }
    }, 500)
  }

  async function callV1() {
    if (!token || !tried) return
    setCalling(true)
    try {
      const u = new URL(tried.request.url)
      const res = await fetch(u.pathname + u.search, {
        method: tried.request.method,
        headers: { ...headers, ...(tried.request.method === 'POST' && { 'Content-Type': 'application/json' }) },
        body: tried.request.method === 'POST' ? JSON.stringify(tried.request.body ?? {}) : undefined,
      })
      const body = (await res.json().catch(() => null)) as { data?: Record<string, unknown>[]; errors?: { error_code?: string; error_message?: string }[] } | null
      const publicData = ((tried.response.body as { data?: Record<string, unknown>[] } | null)?.data ?? [])
      const personal = body?.data ?? []
      const idKey = Object.keys(personal[0] ?? publicData[0] ?? {})[0] ?? 'id'
      setCall({
        status: res.status,
        ok: res.ok,
        message: res.ok ? null : body?.errors?.[0]?.error_message ?? `HTTP ${res.status}`,
        diffs: res.ok ? compareAnswers(idKey, publicData, personal) : [],
      })
    } catch (err) {
      setCall({ status: 0, ok: false, message: (err as Error).message, diffs: [] })
    } finally {
      setCalling(false)
    }
  }

  const info = token ? readToken(token) : null
  const left = info?.exp ? Math.floor(info.exp - now / 1000) : null
  const curl = token && tried ? curlFor(tried.request, headers) : null
  const modeText = { either: "a person's token OR a service token", both: "a person's token AND the service token", user_only: "only a person's token" }[saved.tokenMode]
  const changed = call?.diffs.filter((d) => d.changed) ?? []

  return (
    <section className="rounded-2xl border bg-background p-4 sm:p-5">
      <h2 className="flex items-center gap-2 font-semibold"><LogIn className="size-4" aria-hidden="true" />Test as a signed-in person</h2>
      <p className="mt-0.5 text-sm text-muted-foreground">
        Signs a test user in on the real login page (like Jivox's broker), then calls /v1 with their token. The token stays in this tab only.
      </p>

      {!endpoints ? (
        <p className="mt-3 text-sm text-muted-foreground">Available after a successful Test connection of the saved discovery address.</p>
      ) : (
        <div className="mt-3 flex flex-col gap-3">
          {!saved.enabled && (
            <Note>User login is OFF: /v1 refuses a person's token (401). Switch it on above and save.</Note>
          )}
          {!testerAllowed && (
            <Note>
              Allowed clients doesn't include <code className="font-mono">{TESTER_CLIENT}</code>, so /v1 would refuse test sign-in tokens (401).{' '}
              {props.draftHasTester ? (
                <span className="font-medium">Added: press Save below.</span>
              ) : (
                <button type="button" onClick={props.onAllowTester} className="font-medium text-primary underline-offset-2 hover:underline">Allow test sign-ins</button>
              )}
            </Note>
          )}

          {!token ? (
            <div>
              <Button variant="outline" onClick={signIn} disabled={busy}>
                {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <LogIn className="size-4" aria-hidden="true" />}
                {busy ? 'Waiting for the sign-in window…' : 'Sign in as a test user'}
              </Button>
              <p className="mt-1.5 text-xs text-muted-foreground">Test users: anita, rahul, meera, jivox-test (@brandstore.test). Their passwords are in keycloak/.env.render (or .env.local on the Mac).</p>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-md bg-emerald-500/10 px-2.5 py-1 text-sm font-medium text-emerald-700 dark:text-emerald-400">
                  <UserCheck className="size-4" aria-hidden="true" />Signed in as {info?.email ?? 'someone without an email'}
                </span>
                {left !== null && (
                  <span className={cn('text-sm tabular-nums', left > 0 ? 'text-muted-foreground' : 'text-destructive')}>
                    {left > 0 ? `token expires in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` : 'token expired: sign in again'}
                  </span>
                )}
                <span className="flex-1" />
                <CopyButton value={token} label="Copy token" />
                <Button variant="ghost" size="sm" onClick={signIn} disabled={busy}>Sign in again</Button>
                <Button variant="ghost" size="sm" onClick={() => { setToken(null); setCall(null); setTried(null) }}>Forget</Button>
              </div>

              {tried?.status === 'draft' && <Note>This API is a draft: /v1 answers 404 until you publish it.</Note>}
              <div className="flex flex-col gap-1.5">
                <p className="text-sm font-medium">Send</p>
                <div role="radiogroup" aria-label="What to send" className="flex flex-wrap gap-1.5">
                  {(['person', 'service', 'both'] as const).map((c) => (
                    <button
                      key={c}
                      type="button"
                      role="radio"
                      aria-checked={choice === c}
                      disabled={c === 'both' && bothImpossible(props.serviceStyle)}
                      onClick={() => { setChoice(c); setCall(null) }}
                      className={cn('rounded-md border px-2.5 py-1 text-xs font-medium disabled:opacity-40', choice === c ? 'border-primary bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted')}
                    >
                      {c === 'person' ? "The person's token" : c === 'service' ? 'The service token' : 'Both'}
                    </button>
                  ))}
                  {choice !== 'person' && usable.length > 1 && (
                    <select aria-label="Which service token" value={chosenService?.id ?? ''} onChange={(e) => { setServiceId(e.target.value); setCall(null) }} className="rounded-md border bg-background px-2 py-1 text-xs">
                      {usable.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.hint}…)</option>)}
                    </select>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  This API needs {saved.enabled ? modeText : 'a service token (login is OFF)'}.
                  {choice !== 'person' && !usable.length && ' No usable service token: make one on the Test tab.'}
                  {choice !== 'person' && usable.length > 0 && chosenService && ` Service token: "${chosenService.name}" (${chosenService.hint}…) in ${props.serviceStyle === 'x-api-key' ? 'X-Api-Key' : 'Authorization: Bearer'}.`}
                  {bothImpossible(props.serviceStyle) && ' "Both" needs the X-Api-Key header style.'}
                </p>
              </div>
              {curl && (
                <div>
                  <div className="flex items-center justify-between">
                    <p className="text-sm font-medium">curl (ready to paste)</p>
                    <CopyButton value={curl} label="Copy curl" />
                  </div>
                  <code className="mt-1 block max-h-28 overflow-y-auto rounded-lg bg-muted px-3 py-2 font-mono text-xs break-all">{curl}</code>
                </div>
              )}
              <div>
                <Button onClick={callV1} disabled={calling || !tried || (left !== null && left <= 0)}>
                  {calling ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Play className="size-4" aria-hidden="true" />}
                  Call /v1 now
                </Button>
              </div>
              {call && (
                <div aria-live="polite" className="text-sm">
                  {call.ok ? (
                    <>
                      <p className="flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-400">
                        <CircleCheck className="size-4" aria-hidden="true" />
                        HTTP {call.status} · {changed.length ? `${changed.length} value${changed.length === 1 ? '' : 's'} personal for ${info?.email}` : 'same as not signed in (no member rows for this person, or no personal fields)'}
                      </p>
                      {call.diffs.length > 0 && (
                        <div className="mt-2 overflow-x-auto">
                          <table className="w-full min-w-[28rem] text-left text-xs">
                            <thead className="text-muted-foreground">
                              <tr><th className="py-1 pr-3 font-medium">Id</th><th className="pr-3 font-medium">Key</th><th className="pr-3 font-medium">Not signed in</th><th className="font-medium">{info?.email ?? 'Signed in'}</th></tr>
                            </thead>
                            <tbody className="font-mono">
                              {[...changed, ...call.diffs.filter((d) => !d.changed)].map((d) => (
                                <tr key={`${d.id}|${d.key}`} className="border-t">
                                  <td className="py-1 pr-3">{d.id}</td>
                                  <td className="pr-3">{d.key}</td>
                                  <td className="pr-3 text-muted-foreground">{show(d.public)}</td>
                                  <td className={cn(d.changed && 'font-semibold text-emerald-700 dark:text-emerald-400')}>{show(d.personal)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </>
                  ) : (
                    <p className="flex items-start gap-1.5 text-destructive">
                      <CircleX className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                      {call.status ? `HTTP ${call.status}: ` : ''}{call.message}
                    </p>
                  )}
                </div>
              )}
            </>
          )}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </div>
      )}
    </section>
  )
}

const show = (v: unknown) => (v === undefined ? 'left out' : JSON.stringify(v))

function Note({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex gap-2 text-sm text-amber-700 dark:text-amber-400">
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span>{children}</span>
    </p>
  )
}
