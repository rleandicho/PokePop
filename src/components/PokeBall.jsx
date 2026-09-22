// Pokéball that changes with light/dark mode (mirrors the card index logo).
// Styling (.theme-ball, .luxury-ball, .love-ball, ...) lives in App.css / index.css.
export default function PokeBall({ isDark, size = '0.75em' }) {
  const ballClass = isDark ? 'luxury-ball' : 'love-ball'
  const mark      = isDark ? 'L' : '♥'
  return (
    <span
      className={`theme-ball ${ballClass}`}
      style={{ width: size, height: size, flexShrink: 0, display: 'inline-block', verticalAlign: 'middle' }}
    >
      <span className="theme-ball__top" />
      <span className="theme-ball__band" />
      <span className="theme-ball__button" />
      <span className="theme-ball__mark">{mark}</span>
    </span>
  )
}
