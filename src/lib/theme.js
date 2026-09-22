export const THEME_STORAGE_KEY = 'pokepop-theme'

export function getStoredTheme() {
  if (typeof window === 'undefined') return 'light'
  const stored = window.localStorage.getItem(THEME_STORAGE_KEY)
  return stored === 'dark' ? 'dark' : 'light'
}

export function applyTheme(mode) {
  if (typeof document === 'undefined') return
  document.body.dataset.theme = mode
  document.documentElement.dataset.theme = mode
  window.localStorage.setItem(THEME_STORAGE_KEY, mode)
}

// Editorial color/font tokens — originally lived only in HomePageEditorial.jsx,
// shared here so other screens (e.g. WishlistDashboard's logged-out state) can
// render the same light/dark-aware components (MiniAuthModal, PokeBall, ...).
export function getTokens(isDark) {
  if (isDark) {
    return {
      pageBg:       'radial-gradient(circle at top, #3b1b63 0%, #24133b 38%, #151227 100%)',
      bgCard:       'rgba(40, 25, 70, 0.55)',
      bgCardStrong: 'rgba(50, 32, 88, 0.85)',
      border:       'rgba(192, 132, 252, 0.24)',
      borderStrong: 'rgba(168, 130, 255, 0.28)',
      ink0:         '#d6d0e6',
      ink1:         '#b8afd0',
      ink2:         '#8d82a8',
      ink3:         '#5b5072',
      brand:        '#c084fc',
      brandSoft:    '#f0abfc',
      gold:         'oklch(82% 0.13 85)',
      navBg:        'rgba(21, 18, 39, 0.92)',
      sideBg:       'rgba(21, 18, 39, 0.45)',
      spotlightBg:  'linear-gradient(155deg, rgba(60,40,110,0.7), rgba(30,18,60,0.85))',
      fontDisplay:  '"Instrument Serif", "Playfair Display", Georgia, serif',
      fontSans:     '"Geist", -apple-system, BlinkMacSystemFont, sans-serif',
      fontMono:     '"Geist Mono", ui-monospace, monospace',
    }
  }
  return {
    pageBg:       'linear-gradient(135deg, #FFD1DC 0%, #FFF0F5 50%, #B2E2F2 100%)',
    bgCard:       'rgba(255, 255, 255, 0.78)',
    bgCardStrong: 'rgba(255, 255, 255, 0.92)',
    border:       'rgba(244, 114, 182, 0.28)',
    borderStrong: 'rgba(244, 114, 182, 0.45)',
    ink0:         '#374151',
    ink1:         '#6b7280',
    ink2:         '#9ca3af',
    ink3:         '#d1d5db',
    brand:        '#ec4899',
    brandSoft:    '#f472b6',
    gold:         '#d97706',
    navBg:        'rgba(255, 255, 255, 0.88)',
    sideBg:       'rgba(255, 255, 255, 0.55)',
    spotlightBg:  'linear-gradient(155deg, rgba(255,209,220,0.75), rgba(255,240,245,0.85))',
    fontDisplay:  '"Instrument Serif", "Playfair Display", Georgia, serif',
    fontSans:     '"Geist", -apple-system, BlinkMacSystemFont, sans-serif',
    fontMono:     '"Geist Mono", ui-monospace, monospace',
  }
}
