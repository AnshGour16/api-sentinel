import { promises as dnsPromises, LookupAddress, LookupOptions } from 'dns';
import net from 'net';
import { env } from '../config/env';

/**
 * SSRF prevention utilities.
 *
 * Validation happens in two layers:
 *  1. Synchronous structural validation (scheme, credentials, literal IPs).
 *  2. Asynchronous DNS resolution immediately before any outbound request.
 *     Every resolved address must be public, and the validated addresses are
 *     pinned into the HTTP connection lookup to prevent DNS rebinding.
 */

const PROHIBITED_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '::1',
  '0.0.0.0',
  '169.254.169.254', // AWS/GCP/Azure instance metadata
  'metadata.google.internal',
  'metadata',
]);

const DNS_LOOKUP_TIMEOUT_MS = 5000;

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

export interface UrlValidationResult {
  isValid: boolean;
  normalizedUrl?: string;
  error?: string;
  /** Populated by validateTargetUrlSecure after DNS resolution. */
  resolvedAddresses?: ResolvedAddress[];
}

function stripBrackets(hostname: string): string {
  return hostname.toLowerCase().trim().replace(/^\[|\]$/g, '');
}

function mappedIPv4FromIPv6(ip: string): string | null {
  const clean = stripBrackets(ip).split('%')[0];

  const dottedMatch = clean.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i);
  if (dottedMatch) return dottedMatch[1];

  const hexMatch = clean.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (hexMatch) {
    const high = parseInt(hexMatch[1], 16);
    const low = parseInt(hexMatch[2], 16);
    return [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.');
  }

  const fullMappedMatch = clean.match(
    /^(?:0{1,4}:){5}ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i
  );
  if (fullMappedMatch) {
    const high = parseInt(fullMappedMatch[1], 16);
    const low = parseInt(fullMappedMatch[2], 16);
    return [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.');
  }

  return null;
}

/**
 * Checks if an IPv4 address belongs to a private, loopback, or reserved range.
 */
export function isPrivateOrReservedIPv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => parseInt(p, 10));
  if (parts.length !== 4 || parts.some(isNaN) || parts.some((p) => p < 0 || p > 255)) {
    return false;
  }

  const [b0, b1] = parts;

  if (b0 === 0) return true; // 0.0.0.0/8
  if (b0 === 10) return true; // 10.0.0.0/8
  if (b0 === 127) return true; // 127.0.0.0/8
  if (b0 === 169 && b1 === 254) return true; // link-local
  if (b0 === 172 && b1 >= 16 && b1 <= 31) return true; // 172.16.0.0/12
  if (b0 === 192 && b1 === 168) return true; // 192.168.0.0/16
  if (b0 === 100 && b1 >= 64 && b1 <= 127) return true; // carrier-grade NAT 100.64/10
  if (b0 === 192 && b1 === 0 && parts[2] === 0) return true; // IETF protocol assignments
  if (b0 === 192 && b1 === 0 && parts[2] === 2) return true; // TEST-NET-1
  if (b0 === 198 && (b1 === 18 || b1 === 19)) return true; // benchmarking
  if (b0 === 198 && b1 === 51 && parts[2] === 100) return true; // TEST-NET-2
  if (b0 === 203 && b1 === 0 && parts[2] === 113) return true; // TEST-NET-3
  if (b0 >= 224 && b0 <= 239) return true; // multicast
  if (b0 >= 240) return true; // reserved / broadcast

  return false;
}

/**
 * Checks if an IPv6 address is loopback, unique-local, link-local, or an
 * IPv4-mapped private address.
 */
export function isPrivateOrReservedIPv6(ip: string): boolean {
  const cleanIp = stripBrackets(ip).split('%')[0];

  if (cleanIp === '::1' || cleanIp === '::') return true;
  if (cleanIp.startsWith('fc') || cleanIp.startsWith('fd')) return true; // fc00::/7
  if (cleanIp.startsWith('fe80:') || cleanIp === 'fe80') return true; // fe80::/10
  if (cleanIp.startsWith('ff')) return true; // multicast ff00::/8
  if (cleanIp.startsWith('2001:db8')) return true; // documentation range

  const mapped = mappedIPv4FromIPv6(cleanIp);
  if (mapped) {
    return isPrivateOrReservedIPv4(mapped);
  }

  return false;
}

export function isPrivateOrReservedAddress(address: string): boolean {
  const clean = stripBrackets(address);
  const family = net.isIP(clean);
  if (family === 4) return isPrivateOrReservedIPv4(clean);
  if (family === 6) return isPrivateOrReservedIPv6(clean);
  return true;
}

function isExplicitMockTarget(parsed: URL): boolean {
  if (env.NODE_ENV === 'production' || !env.MOCK_API_URL) return false;

  try {
    const mockParsed = new URL(env.MOCK_API_URL);
    const hostname = stripBrackets(parsed.hostname);
    const mockHostname = stripBrackets(mockParsed.hostname);
    const isMockHost =
      hostname === mockHostname || hostname === 'localhost' || hostname === '127.0.0.1';
    return isMockHost && parsed.port === mockParsed.port;
  } catch {
    return false;
  }
}

/**
 * Validates target URLs according to the SSRF prevention rules:
 * 1. Allow only HTTP and HTTPS schemes.
 * 2. Reject embedded credentials in URLs (user:pass@host).
 * 3. Reject loopback, private, link-local, multicast, and reserved IP literals.
 * 4. Reject cloud metadata endpoints.
 * 5. Allow the explicit mock API target in development/test environments.
 *
 * Hostnames require the asynchronous DNS check in validateTargetUrlSecure().
 */
export function validateTargetUrl(rawUrl: string): UrlValidationResult {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { isValid: false, error: 'Target URL must be a non-empty string' };
  }

  const trimmed = rawUrl.trim();

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { isValid: false, error: 'Target URL is malformed or invalid' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      isValid: false,
      error: `Unsupported protocol "${parsed.protocol}". Only "http:" and "https:" are allowed`,
    };
  }

  if (parsed.username || parsed.password) {
    return {
      isValid: false,
      error: 'Target URL must not contain embedded username or password credentials',
    };
  }

  const hostname = stripBrackets(parsed.hostname);

  if (isExplicitMockTarget(parsed)) {
    return { isValid: true, normalizedUrl: parsed.toString() };
  }

  if (PROHIBITED_HOSTS.has(hostname)) {
    return {
      isValid: false,
      error: `Target host "${hostname}" is prohibited for security reasons`,
    };
  }

  if (hostname.endsWith('.localhost') || hostname.endsWith('.local')) {
    return {
      isValid: false,
      error: `Target host "${hostname}" is prohibited`,
    };
  }

  if (net.isIPv4(hostname) && isPrivateOrReservedIPv4(hostname)) {
    return {
      isValid: false,
      error: `Target IP "${hostname}" is in a private, loopback, or reserved range`,
    };
  }

  if (net.isIPv6(hostname) && isPrivateOrReservedIPv6(hostname)) {
    return {
      isValid: false,
      error: `Target IP "${hostname}" is in a private, loopback, or reserved range`,
    };
  }

  return {
    isValid: true,
    normalizedUrl: parsed.toString(),
  };
}

async function resolveWithTimeout(hostname: string): Promise<ResolvedAddress[]> {
  let timeoutHandle: NodeJS.Timeout | undefined;

  const timeout = new Promise<never>((_, reject) => {
    timeoutHandle = setTimeout(
      () => reject(new Error(`DNS resolution timed out after ${DNS_LOOKUP_TIMEOUT_MS}ms`)),
      DNS_LOOKUP_TIMEOUT_MS
    );
  });

  try {
    const addresses = await Promise.race([
      dnsPromises.lookup(hostname, { all: true, verbatim: true }),
      timeout,
    ]);

    return addresses.map((entry) => ({
      address: stripBrackets(entry.address),
      family: entry.family === 6 ? 6 : 4,
    }));
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
  }
}

/**
 * Performs structural validation plus a fresh DNS resolution. Every resolved
 * address must be public (unless this is the explicitly allowed development
 * mock target). The returned addresses should be pinned into the socket
 * lookup so a second DNS answer cannot redirect the request to a private IP.
 */
export async function validateTargetUrlSecure(rawUrl: string): Promise<UrlValidationResult> {
  const structural = validateTargetUrl(rawUrl);
  if (!structural.isValid || !structural.normalizedUrl) {
    return structural;
  }

  const parsed = new URL(structural.normalizedUrl);
  const hostname = stripBrackets(parsed.hostname);
  const explicitMock = isExplicitMockTarget(parsed);

  if (net.isIP(hostname)) {
    return {
      ...structural,
      resolvedAddresses: [
        { address: hostname, family: net.isIPv4(hostname) ? 4 : 6 },
      ],
    };
  }

  let addresses: ResolvedAddress[];
  try {
    addresses = await resolveWithTimeout(hostname);
  } catch (err) {
    return {
      isValid: false,
      error: `Unable to resolve target host "${hostname}": ${
        err instanceof Error ? err.message : 'DNS resolution failed'
      }`,
    };
  }

  if (addresses.length === 0) {
    return {
      isValid: false,
      error: `Target host "${hostname}" did not resolve to any address`,
    };
  }

  if (!explicitMock) {
    const unsafe = addresses.find((entry) => isPrivateOrReservedAddress(entry.address));
    if (unsafe) {
      return {
        isValid: false,
        error: `Target host "${hostname}" resolves to a private, loopback, or reserved address`,
      };
    }
  }

  // Prefer IPv4 for the local mock API to avoid IPv6-only listeners.
  addresses.sort((a, b) => a.family - b.family);

  return {
    ...structural,
    resolvedAddresses: addresses,
  };
}

type PinnedLookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number
) => void;

/**
 * Builds a DNS lookup compatible with net.connect/undici that only returns
 * addresses validated by validateTargetUrlSecure(). This closes the DNS
 * rebinding window between validation and request execution.
 */
export function createPinnedLookup(
  addresses: ResolvedAddress[]
): (hostname: string, options: LookupOptions, callback: PinnedLookupCallback) => void {
  return (_hostname: string, opts: LookupOptions, callback: PinnedLookupCallback): void => {
    const requestedFamily = Number(opts.family) || 0;
    const candidates = requestedFamily
      ? addresses.filter((entry) => entry.family === requestedFamily)
      : addresses;

    if (candidates.length === 0) {
      const error = new Error('No validated address is available for the requested family') as NodeJS.ErrnoException;
      error.code = 'ENOTFOUND';
      callback(error, '', 0);
      return;
    }

    if (opts.all) {
      callback(
        null,
        candidates.map((entry) => ({ address: entry.address, family: entry.family })),
        0
      );
      return;
    }

    callback(null, candidates[0].address, candidates[0].family);
  };
}
