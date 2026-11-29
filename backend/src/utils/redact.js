// Removes secrets from log entries before they are stored.
//
// Log entries can be read on the Logs page, so a message or its metadata must
// never carry a password, a token or an Authorization header. Values are
// replaced with REDACTED; the key or prefix stays so the entry still reads.

export const REDACTED = '[REDACTED]';

// Keys whose values are secret, wherever they appear in metadata.
const SECRET_KEY = /^(authorization|cookie|set-cookie|password|passwd|pass|secret|clientsecret|client_secret|token|accesstoken|access_token|refreshtoken|refresh_token|idtoken|id_token|apikey|api_key|x-api-key|x-printer-token|privatekey|private_key|jwt)$/i;

// Key names inside free text, e.g. `password=…`, `"token":"…"`, `Token: …`.
const KEY_NAMES =
  'authorization|cookie|password|passwd|secret|client_secret|clientSecret|token|access_token|accessToken|refresh_token|refreshToken|id_token|idToken|api_key|apiKey|x-api-key|x-printer-token|private_key|privateKey';

const TEXT_RULES = [
  // Authorization schemes: "Bearer abc", "Basic abc".
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, `$1 ${REDACTED}`],
  // "key": "value" in JSON.
  [new RegExp(`("(?:${KEY_NAMES})"\\s*:\\s*)"(?:[^"\\\\]|\\\\.)*"`, 'gi'), `$1"${REDACTED}"`],
  // key=value or key: value in text, query strings and headers.
  [new RegExp(`\\b((?:${KEY_NAMES})\\s*[=:]\\s*)(?!\\[REDACTED\\]|Bearer\\b|Basic\\b)[^\\s&,;"'}]+`, 'gi'), `$1${REDACTED}`],
  // SpoolSync API and printer tokens.
  [/\bss_[A-Za-z0-9_-]{8,}/g, `ss_${REDACTED}`],
  // JSON Web Tokens.
  [/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g, REDACTED],
];

/** Text with secrets replaced. Anything that is not a string is returned as is. */
export function redactText(text) {
  if (typeof text !== 'string') return text;
  return TEXT_RULES.reduce((out, [re, sub]) => out.replace(re, sub), text);
}

/** A copy of a metadata value with secret keys and secrets in strings replaced. */
export function redactValue(value, depth = 0) {
  if (depth > 10) return REDACTED;
  if (typeof value === 'string') return redactText(value);
  if (Array.isArray(value)) return value.map((v) => redactValue(v, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SECRET_KEY.test(k) && v != null && v !== '' ? REDACTED : redactValue(v, depth + 1);
    }
    return out;
  }
  return value;
}
