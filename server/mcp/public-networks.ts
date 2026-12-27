/**
 * Public MCP view of a network. Fields are named one by one so a later
 * addition to NetworkConfig cannot appear in list_networks or
 * explorer://networks by default.
 */

import {
  NETWORK_IDS,
  NETWORKS,
  type NetworkId,
} from '../../src/config/networks.ts'

export const PUBLIC_NETWORK_KEYS = [
  'id',
  'name',
  'chainId',
  'explorerName',
  'explorerUrl',
  'nativeSymbol',
] as const

export type PublicNetwork = {
  id: NetworkId
  name: string
  chainId: number
  explorerName: string | null
  explorerUrl: string | null
  nativeSymbol: string
}

export function toPublicNetwork(id: NetworkId): PublicNetwork {
  const network = NETWORKS[id]
  return {
    id: network.id,
    name: network.name,
    chainId: network.chainId,
    explorerName: network.explorerName,
    explorerUrl: network.explorerUrl,
    nativeSymbol: network.nativeSymbol,
  }
}

export function listPublicNetworks(): PublicNetwork[] {
  return NETWORK_IDS.map((id) => toPublicNetwork(id))
}
