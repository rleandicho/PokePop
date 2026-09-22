import { useState } from 'react'
import { supabase } from '../lib/supabase'
import PokeBall from './PokeBall'

// Compact sign-in / sign-up overlay. Originally lived only on the editorial home page;
// shared here so any "you need to log in" empty state (Browse, Collection, Binder, ...)
// can offer sign-in without sending the user back to the home page first.
export default function MiniAuthModal({
  T, isDark, onClose,
  title    = 'Log in to track your collection',
  subtitle = 'Sign in with your email and password',
}) {
  const [email,    setEmail]    = useState('')
  const [password, setPassword] = useState('')
  const [isSignUp, setIsSignUp] = useState(false)
  const [loading,  setLoading]  = useState(false)
  const [error,    setError]    = useState(null)

  async function handleSubmit(e) {
    e.preventDefault()
    setLoading(true)
    setError(null)
    const fn = isSignUp
      ? supabase.auth.signUp({ email, password })
      : supabase.auth.signInWithPassword({ email, password })
    const { error: err } = await fn
    setLoading(false)
    if (err) { setError(err.message); return }
    onClose()
  }

  return (
    <div
      style={{ position: 'fixed', inset: 0, zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20,
        background: 'rgba(0,0,0,0.45)', backdropFilter: 'blur(8px)' }}
      onClick={onClose}
    >
      <div
        style={{ background: T.bgCard, borderRadius: 24, padding: '28px 24px', width: '100%', maxWidth: 360,
          boxShadow: '0 20px 60px rgba(0,0,0,0.3)', border: `1px solid ${T.border}` }}
        onClick={e => e.stopPropagation()}
      >
        <div style={{ textAlign: 'center', marginBottom: 20 }}>
          <div style={{ marginBottom: 10 }}>
            <PokeBall isDark={isDark} size="36px" />
          </div>
          <div style={{ fontSize: 18, fontWeight: 700, color: T.ink0, marginBottom: 4 }}>
            {isSignUp ? 'Create account' : title}
          </div>
          <div style={{ fontSize: 13, color: T.ink2 }}>
            {isSignUp ? 'Pick an email and password to get started' : subtitle}
          </div>
        </div>
        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <input
            type="email" value={email} onChange={e => setEmail(e.target.value)}
            placeholder="Email" required autoFocus
            style={{ padding: '10px 14px', borderRadius: 12, border: `1px solid ${T.border}`,
              background: T.bgCardStrong, color: T.ink0, fontSize: 14, outline: 'none', fontFamily: T.fontSans }}
          />
          <input
            type="password" value={password} onChange={e => setPassword(e.target.value)}
            placeholder="Password" required
            style={{ padding: '10px 14px', borderRadius: 12, border: `1px solid ${T.border}`,
              background: T.bgCardStrong, color: T.ink0, fontSize: 14, outline: 'none', fontFamily: T.fontSans }}
          />
          {error && <div style={{ fontSize: 12, color: '#ef4444', textAlign: 'center' }}>{error}</div>}
          <button
            type="submit" disabled={loading}
            style={{ padding: '11px', borderRadius: 12, background: 'linear-gradient(135deg, #f9a8d4, #c084fc)',
              color: 'white', fontWeight: 700, fontSize: 14, border: 'none', cursor: 'pointer', marginTop: 4 }}
          >
            {loading ? '…' : isSignUp ? 'Create account' : 'Sign in'}
          </button>
        </form>
        <button
          onClick={() => setIsSignUp(p => !p)}
          style={{ display: 'block', width: '100%', textAlign: 'center', marginTop: 12,
            fontSize: 12, color: T.ink2, background: 'none', border: 'none', cursor: 'pointer' }}
        >
          {isSignUp ? 'Already have an account? Sign in' : "Don't have an account? Sign up"}
        </button>
      </div>
    </div>
  )
}
