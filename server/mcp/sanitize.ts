/**
 * Scrub server-side RPC URLs and the Etherscan API key from text that
 * leaves the MCP boundary. Match by configured value (full URL, host,
 * and credential-like leftovers) and by URL shape so a viem message-format
 * change cannot reopen the leak. Short path fragments are not replaced as
 * raw substrings: values such as `polygon-amoy` or `sepolia` also appear
 * in public MCP fields.
 */

import { NETWORK_IDS, NETWORKS } from '../../src/config/networks.ts'
import { getEtherscanApiKey, getEnv } from '../../src/lib/env.ts'

const REDACTED = '[redacted]'
const URL_RE = /\b(?:https?|wss?):\/\/[^\s"'<>\\]+/gi
const TRAILING_PUNCT_RE = /[),.;:]+$/
const MIN_KEY_LEN = 4
const MIN_CREDENTIAL_FRAGMENT_LEN = 16

const RPC_ENV_NAMES = [
  'VITE_FORTEL2_SEPOLIA_RPC_URL',
  'FORTEL2_SEPOLIA_RPC_URL',
  'VITE_FORTEL2_SEPOLIA_READ_RPC_URL',
  'FORTEL2_SEPOLIA_READ_RPC_URL',
  'VITE_POLYGON_AMOY_RPC_URL',
  'POLYGON_AMOY_RPC_URL',
  'VITE_BASE_SEPOLIA_RPC_URL',
  'BASE_SEPOLIA_RPC_URL',
] as const

function addSecret(secrets: Set<string>, value: string | undefined, minLen = 1) {
  if (!value) return
  const trimmed = value.trim()
  if (trimmed.length < minLen) return
  secrets.add(trimmed)
}

function publicAllowlist(): Set<string> {
  const allow = new Set<string>()
  for (const id of NETWORK_IDS) {
    const network = NETWORKS[id]
    allow.add(network.id)
    allow.add(network.name)
    allow.add(network.nativeSymbol)
    if (network.explorerName) allow.add(network.explorerName)
    if (network.explorerUrl) {
      allow.add(network.explorerUrl)
      try {
        const parsed = new URL(network.explorerUrl)
        allow.add(parsed.hostname)
        allow.add(parsed.host)
      } catch {
        // Ignore a malformed explorer URL; it is not a credential.
      }
    }
  }
  return allow
}

function isPublicFragment(value: string, allow: Set<string>): boolean {
  if (allow.has(value)) return true
  for (const item of allow) {
    if (item.includes(value)) return true
  }
  return false
}

function addCredentialFragment(
  secrets: Set<string>,
  value: string | undefined,
  allow: Set<string>,
) {
  if (!value) return
  const trimmed = value.trim()
  if (trimmed.length < MIN_CREDENTIAL_FRAGMENT_LEN) return
  if (isPublicFragment(trimmed, allow)) return
  secrets.add(trimmed)
}

function addUrlSecrets(
  urls: Set<string>,
  hosts: Set<string>,
  fragments: Set<string>,
  raw: string | undefined,
  allow: Set<string>,
) {
  if (!raw) return
  const url = raw.trim()
  if (!url) return
  addSecret(urls, url)
  try {
    const parsed = new URL(url)
    addSecret(hosts, parsed.hostname)
    addSecret(hosts, parsed.host)
    addCredentialFragment(fragments, parsed.username, allow)
    addCredentialFragment(fragments, parsed.password, allow)
    for (const segment of parsed.pathname.split('/')) {
      if (!segment) continue
      addCredentialFragment(fragments, segment, allow)
      try {
        addCredentialFragment(fragments, decodeURIComponent(segment), allow)
      } catch {
        // Keep the raw segment if it is not valid URI encoding.
      }
    }
    for (const value of parsed.searchParams.values()) {
      addCredentialFragment(fragments, value, allow)
    }
  } catch {
    // Non-URL strings still get exact-value replacement above.
  }
}

function publicExplorerOrigins(): Set<string> {
  const origins = new Set<string>()
  for (const id of NETWORK_IDS) {
    const explorerUrl = NETWORKS[id].explorerUrl
    if (!explorerUrl) continue
    try {
      origins.add(new URL(explorerUrl).origin)
    } catch {
      // Ignore a malformed explorer URL; it is not a credential.
    }
  }
  return origins
}

function collectSecrets(): string[] {
  const allow = publicAllowlist()
  const urls = new Set<string>()
  const hosts = new Set<string>()
  const fragments = new Set<string>()
  const keys = new Set<string>()
  for (const id of NETWORK_IDS) {
    addUrlSecrets(urls, hosts, fragments, NETWORKS[id].rpcUrl, allow)
    addUrlSecrets(urls, hosts, fragments, NETWORKS[id].readRpcUrl, allow)
  }
  for (const name of RPC_ENV_NAMES) {
    addUrlSecrets(urls, hosts, fragments, getEnv(name), allow)
  }
  addSecret(keys, getEtherscanApiKey(), MIN_KEY_LEN)
  addSecret(keys, getEnv('VITE_ETHERSCAN_API_KEY', 'ETHERSCAN_API_KEY'), MIN_KEY_LEN)
  return [...urls, ...hosts, ...keys, ...fragments].sort(
    (a, b) => b.length - a.length,
  )
}

function replaceLiteral(haystack: string, needle: string): string {
  if (!needle || !haystack.includes(needle)) return haystack
  return haystack.split(needle).join(REDACTED)
}

function splitTrailingPunctuation(match: string): { url: string; trailing: string } {
  const url = match.replace(TRAILING_PUNCT_RE, '')
  return { url, trailing: match.slice(url.length) }
}

function isPublicExplorerUrl(candidate: string, origins: Set<string>): boolean {
  try {
    return origins.has(new URL(candidate).origin)
  } catch {
    return false
  }
}

function redactNonPublicUrls(text: string): string {
  const origins = publicExplorerOrigins()
  return text.replace(URL_RE, (match) => {
    const { url, trailing } = splitTrailingPunctuation(match)
    if (isPublicExplorerUrl(url, origins)) return match
    return `${REDACTED}${trailing}`
  })
}

/** Sanitize one outbound MCP string. */
export function sanitizeMcpText(text: string): string {
  // Shape-match first so a host replacement cannot leave a broken URL that
  // still contains a path key. Full configured URLs are also replaced by
  // value in case a message prints them without a scheme we recognise.
  let out = redactNonPublicUrls(text)
  for (const secret of collectSecrets()) {
    out = replaceLiteral(out, secret)
  }
  return redactNonPublicUrls(out)
}

/** Walk JSON-safe values and sanitize every string. */
export function sanitizeMcpValue(value: unknown): unknown {
  if (typeof value === 'string') return sanitizeMcpText(value)
  if (Array.isArray(value)) return value.map((item) => sanitizeMcpValue(item))
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, nested] of Object.entries(value)) {
      out[key] = sanitizeMcpValue(nested)
    }
    return out
  }
  return value
}
