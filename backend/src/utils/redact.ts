/**
 * Centralized redaction utilities.
 *
 * API Sentinel never persists request headers, cookies, or response bodies.
 * These helpers additionally ensure that sensitive values which might appear
 * in URLs or structured log metadata are masked before they reach logs,
 * replay audit records, or emitted events.
 */

const REDACTED = '[REDACTED]';
const MAX_LOG_STRING_LENGTH = 1024;

const SENSITIVE_KEY_PATTERN =
  /(auth|authorization|cookie|credential|key|password|passwd|secret|session|signature|token|bearer|api[-_]?key|access[-_]?token|refresh[-_]?token)/i;

const SENSITIVE_QUERY_PARAM_PATTERN =
  /^(auth|authorization|cookie|credential|key|password|passwd|secret|session|signature|token|bearer|api[-_]?key|apiKey|access[-_]?token|refresh[-_]?token|sig|jwt)$/i;

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key);
}

/**
 * Redacts sensitive query parameters and embedded URL credentials while
 * preserving the rest of the URL for useful diagnostics.
 */
export function redactUrl(rawUrl: string): string {
  if (!rawUrl) return rawUrl;

  const cappedInput =
    rawUrl.length > MAX_LOG_STRING_LENGTH ? `${rawUrl.slice(0, MAX_LOG_STRING_LENGTH)}...` : rawUrl;

  try {
    const parsed = new URL(cappedInput);
    if (parsed.username) parsed.username = REDACTED;
    if (parsed.password) parsed.password = REDACTED;

    for (const key of Array.from(parsed.searchParams.keys())) {
      if (SENSITIVE_QUERY_PARAM_PATTERN.test(key) || isSensitiveKey(key)) {
        parsed.searchParams.set(key, REDACTED);
      }
    }

    return parsed.toString();
  } catch {
    // Not a URL. Mask common key=value pairs defensively.
    return cappedInput.replace(
      /([?&;](?:[^=&#;]+)=)([^&#;]*)/gi,
      (match: string, prefix: string) => {
        const key = prefix.slice(1, -1);
        return SENSITIVE_QUERY_PARAM_PATTERN.test(key) || isSensitiveKey(key)
          ? `${prefix}${REDACTED}`
          : match;
      }
    );
  }
}

export function redactHeaders(
  headers: Record<string, unknown> | undefined
): Record<string, unknown> {
  if (!headers) return {};

  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(headers)) {
    output[key] = isSensitiveKey(key) ? REDACTED : redactValue(key, value);
  }
  return output;
}

function truncate(value: string): string {
  return value.length > MAX_LOG_STRING_LENGTH
    ? `${value.slice(0, MAX_LOG_STRING_LENGTH)}...[truncated]`
    : value;
}

/**
 * Recursively redacts sensitive object keys and truncates long strings.
 * Used for structured log metadata and emitted event payloads.
 */
export function redactValue(key: string, value: unknown, depth = 0): unknown {
  if (isSensitiveKey(key)) return REDACTED;
  if (depth > 6) return '[MAX_DEPTH]';
  if (value === null || value === undefined) return value;

  if (typeof value === 'string') {
    return truncate(value);
  }

  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return value;
  }

  if (Array.isArray(value)) {
    return value.slice(0, 100).map((entry) => redactValue(key, entry, depth + 1));
  }

  if (value instanceof Error) {
    return {
      name: value.name,
      message: truncate(value.message),
    };
  }

  if (typeof value === 'object') {
    const output: Record<string, unknown> = {};
    for (const [childKey, childValue] of Object.entries(value as Record<string, unknown>)) {
      output[childKey] = redactValue(childKey, childValue, depth + 1);
    }
    return output;
  }

  return '[UNSERIALIZABLE]';
}

export function redactObject(input: Record<string, unknown>): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    output[key] = redactValue(key, value);
  }
  return output;
}

export { REDACTED };
