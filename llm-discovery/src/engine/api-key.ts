import { INVALID_CREDENTIAL_CODE, LlmError } from '@deepseek-ai/dsh-llm'

/**
 * The host credential contract this plugin validates against.
 *
 * `@deepseek-ai/dsh-llm` exported `normalizeApiKey`/`assertUsableApiKey` up to
 * the 0.2.0-rc line; the 0.2.3-alpha line removed both (its upgrade guide
 * points consumers at `@deepseek-ai/dsh-credentials`, which the 0.2.0-rc line
 * does not export them from). Keeping the two-line check here lets one build
 * serve both host lines without importing a helper one of them lacks.
 */
export type ApiKeyProblem = 'empty' | 'illegalCharacters'

/** Header-legal printable ASCII: no spaces, no controls, no non-ASCII bytes. */
const LEGAL_API_KEY = /^[\x21-\x7E]+$/

/**
 * Trim a supplied key and decide whether it can be put in an HTTP header.
 * @param raw - the key exactly as stored or typed.
 * @returns the trimmed value, or the reason it cannot be sent.
 */
export function normalizeApiKey(raw: string): { ok: true; value: string } | { ok: false; reason: ApiKeyProblem } {
  const value = raw.trim()
  if (value.length === 0) return { ok: false, reason: 'empty' }
  if (!LEGAL_API_KEY.test(value)) return { ok: false, reason: 'illegalCharacters' }
  return { ok: true, value }
}

/**
 * Resolve a stored key for a provider request, refusing one no header can carry.
 * @param raw - the resolved credential value.
 * @param pkg - the reporting package, used as the failure prefix.
 * @param ref - the credential reference the value came from.
 * @returns the trimmed key.
 * @throws LlmError with `INVALID_CREDENTIAL` when the key is blank or malformed.
 */
export function assertUsableApiKey(raw: string, pkg: string, ref: string): string {
  const checked = normalizeApiKey(raw)
  if (checked.ok) return checked.value
  throw new LlmError(
    checked.reason === 'empty'
      ? `${pkg}: the API key resolved from ${ref} is blank; set ${ref} to the raw key (the web Models page writes it) or export it in the launching environment`
      : `${pkg}: the API key resolved from ${ref} contains characters no HTTP header can carry; set ${ref} to the raw key alone (the web Models page writes it)`,
    INVALID_CREDENTIAL_CODE,
  )
}
