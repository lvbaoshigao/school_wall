// Preset keys remain valid account preferences; custom colors are canonical #rrggbb.
export const ACCENTS = [
  { key: 'indigo', label: '靛蓝', c1: '#7183f0', button: '#5265c4', buttonHover: '#4555ab' },
  { key: 'teal', label: '青碧', c1: '#397d72', button: '#397d72', buttonHover: '#2d655c' },
  { key: 'forest', label: '松绿', c1: '#5cb073', button: '#327845', buttonHover: '#296339' },
  { key: 'amber', label: '琥珀', c1: '#e0a34a', button: '#8a5b16', buttonHover: '#734b12' },
  { key: 'rose', label: '绛红', c1: '#e0708a', button: '#ad3e5d', buttonHover: '#91344e' },
  { key: 'slate', label: '石墨', c1: '#7c8794', button: '#586574', buttonHover: '#475361' },
]

export function normalizeAccent(value) {
  if (typeof value !== 'string') return null
  if (ACCENTS.some(accent => accent.key === value)) return value
  const hex = value.trim().toLowerCase()
  if (/^#[0-9a-f]{6}$/.test(hex)) return hex
  if (/^#[0-9a-f]{3}$/.test(hex)) return '#' + [...hex.slice(1)].map(char => char + char).join('')
  return null
}

const rgb = hex => hex.slice(1).match(/../g).map(value => parseInt(value, 16))
const hex = channels => '#' + channels.map(value => Math.round(value).toString(16).padStart(2, '0')).join('')
const mix = (color, target, amount) => hex(rgb(color).map((channel, i) => channel + (rgb(target)[i] - channel) * amount))
function luminance(color) {
  const channels = rgb(color).map(value => value / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
  return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722
}
export function contrastRatio(a, b) {
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (values[0] + .05) / (values[1] + .05)
}
function readable(color, background, ratio = 4.8) {
  if (contrastRatio(color, background) >= ratio) return color
  const target = luminance(background) > .179 ? '#000000' : '#ffffff'
  let low = 0, high = 1
  // Test the rounded HEX result itself so rounding cannot drop below the target.
  for (let i = 0; i < 20; i++) {
    const middle = (low + high) / 2
    if (contrastRatio(mix(color, target, middle), background) >= ratio) high = middle
    else low = middle
  }
  return mix(color, target, high)
}

export function resolveAccent(value) {
  const key = normalizeAccent(value) || 'teal'
  const preset = ACCENTS.find(accent => accent.key === key)
  const source = preset?.c1 || key
  // References cover opaque cards and the stronger input/raised surfaces in each mode.
  const dark = readable(source, '#3a3b43')
  const light = readable(source, '#eeedf2')
  const button = preset?.button || readable(source, '#ffffff', 5)
  return {
    key, label: preset?.label || '自定义', source, dark, light,
    button, buttonHover: preset?.buttonHover || mix(button, '#000000', .16),
    shadow: rgb(source).join(', '),
  }
}
