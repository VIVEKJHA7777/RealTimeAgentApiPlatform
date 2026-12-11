import { useEffect, useState } from 'react'
import { exchangeCode, handOverToken, SIGNIN_MESSAGE, takePending } from '@/lib/test-signin'

// Keycloak sends the test sign-in window back here (task 9.7e): hand the code to the Login tab that opened it
// (same origin only) and close; without a pop-up, finish here and go back. The code alone is useless without the
// PKCE verifier, which only this browser tab holds.
export function TestSignInCallback() {
  const [text, setText] = useState('Finishing the sign-in…')
  useEffect(() => {
    const p = new URLSearchParams(window.location.search)
    const code = p.get('code'), state = p.get('state'), error = p.get('error_description') || p.get('error')
    // a pop-up: hand the code to the Login tab that opened it (same origin only) and close
    if (window.opener && window.opener !== window) {
      try {
        window.opener.postMessage({ type: SIGNIN_MESSAGE, code, state, error }, window.location.origin)
        window.close()
        setText('Signed in. You can close this window.')
        return
      } catch { /* the opener is gone: finish here */ }
    }
    // the same tab (no pop-up): finish the sign-in we started, then go back to the Login tab
    const pending = takePending()
    if (!pending || pending.state !== state) {
      setText('This sign-in has expired or wasn\'t started here. Go back to the Login tab and press "Sign in as a test user" again.')
      return
    }
    if (error || !code) {
      setText(`Keycloak: ${error ?? 'no code came back'}`)
      return
    }
    exchangeCode(pending.tokenEndpoint, { code, verifier: pending.verifier, redirectUri: pending.redirectUri })
      .then((token) => {
        handOverToken(token)
        window.location.replace(pending.returnTo)
      })
      .catch((err: Error) => setText(`Couldn't get the token: ${err.message}`))
  }, [])
  return <p className="p-8 text-sm text-muted-foreground">{text}</p>
}
