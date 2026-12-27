import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { HttpRequestError } from 'viem'
import { afterEach, describe, expect, it, vi } from 'vitest'

const FORTEL2_RPC =
  'https://rpc-f6ae-fortel2.sentinel.test/v2/PathKeyFortel2AAA111?apikey=QueryValFortel2BBB222'
const FORTEL2_READ =
  'https://read-f6ae-fortel2.sentinel.test/v2/PathKeyFortel2ReadCCC333?apikey=QueryValFortel2ReadDDD444'
const AMOY_RPC =
  'https://rpc-f6ae-amoy.sentinel.test/polygon-amoy/PathKeyAmoyEEE555?apikey=QueryValAmoyFFF666'
const ETHERSCAN_KEY = 'EtherscanKeyF6aeGGG777'

const SENTINEL_PARTS = [
  'rpc-f6ae-fortel2.sentinel.test',
  'PathKeyFortel2AAA111',
  'QueryValFortel2BBB222',
  'read-f6ae-fortel2.sentinel.test',
  'PathKeyFortel2ReadCCC333',
  'QueryValFortel2ReadDDD444',
  'rpc-f6ae-amoy.sentinel.test',
  'PathKeyAmoyEEE555',
  'QueryValAmoyFFF666',
  ETHERSCAN_KEY,
  FORTEL2_RPC,
  FORTEL2_READ,
  AMOY_RPC,
] as const

const PUBLIC_NETWORK_KEYS = [
  'chainId',
  'explorerName',
  'explorerUrl',
  'id',
  'name',
  'nativeSymbol',
] as const

const ADDRESS = '0x0A32b64D50551E39a94Be458DE982fE9Aab573D6'
const TX_HASH =
  '0x876325b24398a3b08bc1abd6901bced99b2ad7e254f427e7b6ef5817288045c7'

vi.stubEnv('VITE_FORTEL2_SEPOLIA_RPC_URL', '')
vi.stubEnv('FORTEL2_SEPOLIA_RPC_URL', FORTEL2_RPC)
vi.stubEnv('VITE_FORTEL2_SEPOLIA_READ_RPC_URL', '')
vi.stubEnv('FORTEL2_SEPOLIA_READ_RPC_URL', FORTEL2_READ)
vi.stubEnv('VITE_POLYGON_AMOY_RPC_URL', '')
vi.stubEnv('POLYGON_AMOY_RPC_URL', AMOY_RPC)
vi.stubEnv('VITE_ETHERSCAN_API_KEY', '')
vi.stubEnv('ETHERSCAN_API_KEY', ETHERSCAN_KEY)

vi.resetModules()

const { NETWORKS } = await import('../../src/config/networks.ts')
const { cacheClear } = await import('../../src/lib/cache.ts')
const { createExplorerMcpServer } = await import('./server.ts')
const { sanitizeMcpText } = await import('./sanitize.ts')

function rpcError(url = FORTEL2_RPC) {
  return new HttpRequestError({
    url,
    body: { method: 'eth_blockNumber' },
    details: 'fetch failed',
  })
}

const mocks = vi.hoisted(() => {
  const reject = () => Promise.reject(new Error('RPC mock was not primed'))
  const client = {
    getBalance: reject,
    readContract: reject,
    getBlock: reject,
    getBlockNumber: reject,
    getTransaction: reject,
    getTransactionReceipt: reject,
    getLogs: reject,
    getTransactionCount: reject,
    getCode: reject,
  }
  return {
    client,
    getPublicClient: () => client,
    createNativeHistoryClient: () => client,
  }
})

vi.mock('../../src/lib/clients.ts', () => ({
  getPublicClient: mocks.getPublicClient,
  resolveRpcUrls: () => [],
}))

vi.mock('../../src/chain/native-history.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/chain/native-history.ts')>()
  return {
    ...actual,
    createNativeHistoryClient: mocks.createNativeHistoryClient,
  }
})

type ToolSession = {
  client: Client
  close: () => Promise<void>
}

const sessions: ToolSession[] = []

function primeRpcFailure(url = FORTEL2_RPC) {
  const err = rpcError(url)
  const reject = () => Promise.reject(err)
  mocks.client.getBalance = reject
  mocks.client.readContract = reject
  mocks.client.getBlock = reject
  mocks.client.getBlockNumber = reject
  mocks.client.getTransaction = reject
  mocks.client.getTransactionReceipt = reject
  mocks.client.getLogs = reject
  mocks.client.getTransactionCount = reject
  mocks.client.getCode = reject
}

afterEach(async () => {
  cacheClear()
  while (sessions.length) {
    const session = sessions.pop()
    if (session) await session.close()
  }
})

async function connectClient(): Promise<Client> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const mcp = createExplorerMcpServer()
  const client = new Client({ name: 'rpc-url-leak-test', version: '1.0.0' })
  await Promise.all([
    mcp.connect(serverTransport),
    client.connect(clientTransport),
  ])
  sessions.push({
    client,
    close: async () => {
      await client.close()
      await mcp.close()
    },
  })
  return client
}

function serialized(value: unknown): string {
  return JSON.stringify(value)
}

function expectNoSentinel(label: string, value: unknown) {
  const text = serialized(value)
  for (const part of SENTINEL_PARTS) {
    expect(text, `${label} leaked ${part}`).not.toContain(part)
  }
}

function toolText(result: unknown): string {
  const typed = result as {
    content?: Array<{ type: string; text?: string }>
  }
  return typed.content?.find((c) => c.type === 'text')?.text ?? ''
}

describe('MCP RPC URL leak (F6ae)', () => {
  it('loads sentinel RPC URLs into NETWORKS before any output assertion', () => {
    expect(NETWORKS['fortel2-sepolia'].rpcUrl).toBe(FORTEL2_RPC)
    expect(NETWORKS['fortel2-sepolia'].readRpcUrl).toBe(FORTEL2_READ)
    expect(NETWORKS['polygon-amoy'].rpcUrl).toBe(AMOY_RPC)
    expect(NETWORKS['fortel2-sepolia'].rpcUrl).toContain('PathKeyFortel2AAA111')
    expect(NETWORKS['fortel2-sepolia'].rpcUrl).toContain('QueryValFortel2BBB222')
  })

  it('T1: list_networks and explorer://networks omit RPC fields and sentinel values', async () => {
    const client = await connectClient()
    const listed = await client.callTool({ name: 'list_networks', arguments: {} })
    const resource = await client.readResource({ uri: 'explorer://networks' })

    expectNoSentinel('list_networks', listed)
    expectNoSentinel('explorer://networks', resource)

    const listedText = toolText(listed)
    const listedPayload = JSON.parse(listedText) as {
      networks: Array<Record<string, unknown>>
    }
    expect(listedPayload.networks).toHaveLength(3)
    for (const network of listedPayload.networks) {
      expect(Object.keys(network).sort()).toEqual([...PUBLIC_NETWORK_KEYS])
    }

    const resourceText = resource.contents[0] && 'text' in resource.contents[0]
      ? resource.contents[0].text
      : ''
    const resourcePayload = JSON.parse(resourceText) as {
      networks: Array<Record<string, unknown>>
    }
    expect(resourcePayload.networks).toHaveLength(3)
    for (const network of resourcePayload.networks) {
      expect(Object.keys(network).sort()).toEqual([...PUBLIC_NETWORK_KEYS])
    }
    expect(listedText).toContain('https://sepolia.basescan.org')
    expect(resourceText).toContain('https://sepolia.basescan.org')
    expect(listedText).toContain('polygon-amoy')
    expect(resourceText).toContain('polygon-amoy')
    expect(listedText).toContain('fortel2-sepolia')
  })

  it('T2/T4: tool and prompt RPC failures leak no sentinel and still name the failure', async () => {
    primeRpcFailure()
    const client = await connectClient()

    const balances = await client.callTool({
      name: 'get_balances',
      arguments: { networkId: 'fortel2-sepolia', address: ADDRESS },
    })
    expectNoSentinel('get_balances', balances)
    const balancesText = toolText(balances)
    expect(balancesText).toMatch(/HTTP request failed|fetch failed/i)
    const balancesPayload = JSON.parse(balancesText) as {
      balances: {
        native: { error?: string }
        tokens: Array<{ error?: string }>
      }
    }
    expect(balancesPayload.balances.native.error).toMatch(
      /HTTP request failed|fetch failed/i,
    )

    const transfers = await client.callTool({
      name: 'get_transfers',
      arguments: { networkId: 'fortel2-sepolia', address: ADDRESS },
    })
    expectNoSentinel('get_transfers', transfers)
    expect(toolText(transfers)).toMatch(/HTTP request failed|fetch failed/i)

    const tx = await client.callTool({
      name: 'get_transaction',
      arguments: { networkId: 'fortel2-sepolia', txHash: TX_HASH },
    })
    expectNoSentinel('get_transaction', tx)
    expect(toolText(tx)).toMatch(/HTTP request failed|fetch failed/i)

    const block = await client.callTool({
      name: 'get_block',
      arguments: {
        networkId: 'fortel2-sepolia',
        blockNumberOrHash: '979595',
      },
    })
    expectNoSentinel('get_block', block)
    expect(toolText(block)).toMatch(/HTTP request failed|fetch failed/i)

    const entity = await client.callTool({
      name: 'get_entity',
      arguments: { entityId: 'ent_acme_us', includeBalances: true },
    })
    expectNoSentinel('get_entity', entity)
    expect(serialized(entity)).toMatch(/HTTP request failed|fetch failed/i)

    const inspect = await client.getPrompt({
      name: 'inspect_address',
      arguments: { networkId: 'fortel2-sepolia', address: ADDRESS },
    })
    expectNoSentinel('inspect_address', inspect)
    const inspectText = inspect.messages
      .map((message) =>
        message.content.type === 'text' ? message.content.text : '',
      )
      .join('\n')
    expect(inspectText).toMatch(/HTTP request failed|fetch failed/i)

    const compare = await client.getPrompt({
      name: 'compare_entities',
      arguments: {
        entityIds: 'ent_acme_us,ent_tokyo_supplier',
        includeBalances: 'true',
      },
    })
    expectNoSentinel('compare_entities', compare)
    const compareText = compare.messages
      .map((message) =>
        message.content.type === 'text' ? message.content.text : '',
      )
      .join('\n')
    expect(compareText).toMatch(/HTTP request failed|fetch failed/i)
  })

  it('T3: sanitizer strips credentialed URL shapes and keeps a public explorer URL', () => {
    const explorer = NETWORKS['base-sepolia'].explorerUrl
    expect(explorer).toBe('https://sepolia.basescan.org')

    const pathKey = sanitizeMcpText(
      `HTTP request failed. URL: ${FORTEL2_RPC}`,
    )
    expect(pathKey).not.toContain('PathKeyFortel2AAA111')
    expect(pathKey).not.toContain('rpc-f6ae-fortel2.sentinel.test')
    expect(pathKey).toMatch(/HTTP request failed/)

    const queryKey = sanitizeMcpText(
      'upstream said https://rpc.example/v2/x?apikey=QueryValFortel2BBB222',
    )
    expect(queryKey).not.toContain('QueryValFortel2BBB222')

    const basicAuth = sanitizeMcpText(
      'dial failed for https://user:SecretPassF6ae@rpc.example:8545/v2/PathKeyFortel2AAA111',
    )
    expect(basicAuth).not.toContain('SecretPassF6ae')
    expect(basicAuth).not.toContain('https://user:SecretPassF6ae@')

    const websocket = sanitizeMcpText(
      'socket wss://ws-f6ae.sentinel.test/v2/PathKeyFortel2AAA111 failed; fallback ws://ws-f6ae.sentinel.test/rpc',
    )
    expect(websocket).not.toContain('wss://')
    expect(websocket).not.toContain('ws://')
    expect(websocket).not.toContain('ws-f6ae.sentinel.test')

    const midSentence = sanitizeMcpText(
      `Could not load block from ${FORTEL2_RPC} on fortel2-sepolia.`,
    )
    expect(midSentence).not.toContain(FORTEL2_RPC)
    expect(midSentence).toContain('fortel2-sepolia')

    const twoUrls = sanitizeMcpText(
      `primary ${FORTEL2_RPC} secondary ${AMOY_RPC}`,
    )
    expect(twoUrls).not.toContain('PathKeyFortel2AAA111')
    expect(twoUrls).not.toContain('PathKeyAmoyEEE555')

    const preserved = sanitizeMcpText(
      `See ${explorer}/address/${ADDRESS} for the public explorer.`,
    )
    expect(preserved).toContain(`${explorer}/address/${ADDRESS}`)

    const etherscan = sanitizeMcpText(
      `Explorer API failed for key ${ETHERSCAN_KEY} at https://api.etherscan.io/v2/api?apikey=${ETHERSCAN_KEY}`,
    )
    expect(etherscan).not.toContain(ETHERSCAN_KEY)

    const publicFields = sanitizeMcpText(
      'polygon-amoy fortel2-sepolia base-sepolia sepolia user',
    )
    expect(publicFields).toBe(
      'polygon-amoy fortel2-sepolia base-sepolia sepolia user',
    )
  })
})
