export const QUALITIES = ['compact', 'balanced', 'high']
export const SCOPES = ['both', 'detail', 'overview', 'none']
export const MAX_IMAGE_COUNTS = [2, 5, 8, 12]
export const CONTEXT_DETAILS = ['minimal', 'standard', 'full']
export const CHAT_CARD_EXPANDS = ['auto', 'always', 'collapsed']
export const DOCK_DEFAULTS = ['expanded', 'collapsed']
export const AFTER_ADD_MODES = ['stay', 'browse']

export const DEFAULT_SETTINGS = {
  quality: 'balanced',
  scope: 'both',
  maxImages: 5,
  highlightShot: true,
  autoAttach: true,
  contextDetail: 'standard',
  chatCardExpand: 'auto',
  showPinsAfterAdd: false,
  dockDefault: 'expanded',
  regionIncludeDom: true,
  afterAdd: 'stay',
}

export const SETTINGS_KEYS = Object.keys(DEFAULT_SETTINGS)

const VALIDATORS = {
  quality: (v) => QUALITIES.includes(v),
  scope: (v) => SCOPES.includes(v),
  maxImages: (v) => MAX_IMAGE_COUNTS.includes(v),
  highlightShot: (v) => typeof v === 'boolean',
  autoAttach: (v) => typeof v === 'boolean',
  contextDetail: (v) => CONTEXT_DETAILS.includes(v),
  chatCardExpand: (v) => CHAT_CARD_EXPANDS.includes(v),
  showPinsAfterAdd: (v) => typeof v === 'boolean',
  dockDefault: (v) => DOCK_DEFAULTS.includes(v),
  regionIncludeDom: (v) => typeof v === 'boolean',
  afterAdd: (v) => AFTER_ADD_MODES.includes(v),
}

export function validateSettingsPatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return false
  const keys = Object.keys(patch)
  if (keys.length === 0) return false
  return keys.every((key) => Object.hasOwn(VALIDATORS, key) && VALIDATORS[key](patch[key]))
}

export function normalizeSettings(input) {
  const out = { ...DEFAULT_SETTINGS }
  if (!input || typeof input !== 'object') return out
  for (const key of SETTINGS_KEYS) {
    if (Object.hasOwn(input, key) && VALIDATORS[key](input[key])) {
      out[key] = input[key]
    }
  }
  return out
}

// 长边只作上限；小选区保留原始像素，不做插值放大。
const presets = {
  compact:  { detail: [800, 0.74], overview: [960, 0.72] },
  balanced: { detail: [1200, 0.88], overview: [1440, 0.86] },
  high:     { detail: [1920, 0.95], overview: [2160, 0.94] },
}

export function captureOptions({ quality, scope, highlightShot = true } = {}) {
  const preset = QUALITIES.includes(quality) ? presets[quality] : presets.balanced
  const options = (kind) => {
    if (scope !== 'both' && scope !== kind) return null
    const [maxEdge, jpegQuality] = preset[kind]
    return kind === 'detail'
      ? { maxEdge, jpegQuality, highlight: highlightShot !== false }
      : { maxEdge, jpegQuality }
  }
  return { detail: options('detail'), overview: options('overview') }
}
