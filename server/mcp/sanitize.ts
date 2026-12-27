/**
 * Scrub server-side RPC URLs and the Etherscan API key from text that
 * leaves the MCP boundary. Match by configured value (full URL, host,
 * path segment, query value) and by URL shape so a viem message-format
 * change cannot reopen the leak.
 */

import { NETWORK_IDS, NETWORKS } from '../../src/config/networks.ts'
import { getEtherscanApiKey, getEnv } from '../../src/lib/env.ts'

const REDACTED = '[redacted]'
const URL_RE = /\b(?:https?|wss?):\/\/[^\s"'<>\\]+/gi
const TRAILING_PUNCT_RE = /[),.;:]+$/
const MIN_FRAGMENT_LEN = 4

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

function addUrlSecrets(secrets: Set<string>, raw: string | undefined) {
  if (!raw) return
  const url = raw.trim()
  if (!url) return
  addSecret(secrets, url)
  try {
    const parsed = new URL(url)
    addSecret(secrets, parsed.hostname)
    addSecret(secrets, parsed.host)
    addSecret(secrets, parsed.username, MIN_FRAGMENT_LEN)
    addSecret(secrets, parsed.password, MIN_FRAGMENT_LEN)
    for (const segment of parsed.pathname.split('/')) {
      if (!segment) continue
      addSecret(secrets, segment, MIN_FRAGMENT_LEN)
      try {
        addSecret(secrets, decodeURIComponent(segment), MIN_FRAGMENT_LEN)
      } catch {
        // Keep the raw segment if it is not valid URI encoding.
      }
    }
    for (const value of parsed.searchParams.values()) {
      addSecret(secrets, value, MIN_FRAGMENT_LEN)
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
  const secrets = new Set<string>()
  for (const id of NETWORK_IDS) {
    addUrlSecrets(secrets, NETWORKS[id].rpcUrl)
    addUrlSecrets(secrets, NETWORKS[id].readRpcUrl)
  }
  for (const name of RPC_ENV_NAMES) {
    addUrlSecrets(secrets, getEnv(name))
  }
  addSecret(secrets, getEtherscanApiKey(), MIN_FRAGMENT_LEN)
  addSecret(secrets, getEnv('VITE_ETHERSCAN_API_KEY', 'ETHERSCAN_API_KEY'), MIN_FRAGMENT_LEN)
  return [...secrets].sort((a, b) => b.length - a.length)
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

/** Sanitize one outbound MCP string. */
export function sanitizeMcpText(text: string): string {
  let out = text
  for (const secret of collectSecrets()) {
    out = replaceLiteral(out, secret)
  }
  const origins = publicExplorerOrigins()
  return out.replace(URL_RE, (match) => {
    const { url, trailing } = splitTrailingPunctuation(match)
    if (isPublicExplorerUrl(url, origins)) return match
    return `${REDACTED}${trailing}`
  })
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
