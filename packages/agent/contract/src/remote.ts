/** Shared Typert Remote contract for lucky's own host services: the client
 *  assembly and the host descriptor registration read one namespace/method
 *  table, so a method added here is callable from the console the moment its
 *  service implements it. */
import { z } from 'zod'
import { CORE_NAMESPACES } from './remote-core.js'
import { MEDIA_NAMESPACES } from './remote-media.js'
import { ORG_NAMESPACES } from './remote-org.js'
import { SESSION_NAMESPACES } from './remote-session.js'
import { bindTypertRemote, createTypertRemoteInfo } from '@deepseek-ai/dsh-typert-protocol'
import type {
  InvocationDescriptor,
  TypertGatewayBinding,
  TypertRemoteInfo,
  TypertRemoteMethodSpec,
} from '@deepseek-ai/dsh-typert-protocol'
import type { TypertContribution } from '@deepseek-ai/dsh-typert-registry'

export const REMOTE_PACKAGE = '@lucky/remote'

export interface RemoteNamespace {
  readonly namespace: string
  readonly service: string
  readonly methods: readonly string[]
}

/** Every lucky-hosted Remote namespace. `service` is the Cordis service key
 *  the gateway resolves on the dsh host tree. */
const BASE_NAMESPACES: readonly RemoteNamespace[] = [
  {
    namespace: 'skillStore',
    service: 'skillStore',
    methods: ['listSkills', 'localSearch', 'search', 'sources', 'preview', 'installSkill', 'uninstallSkill', 'skillDetail', 'toggleSkill', 'checkUpdates', 'updateSkill'],
  },
  {
    namespace: 'mcp',
    service: 'mcp',
    methods: ['listServers', 'refresh', 'search', 'sources', 'preview', 'addServer', 'removeServer', 'updateServer', 'toggleServer', 'authorizeServer'],
  },
  { namespace: 'toolCatalog', service: 'toolCatalog', methods: ['listTools', 'toggleTool'] },
  {
    namespace: 'providers',
    service: 'providers',
    methods: [
      'listProviders', 'providerCatalog', 'catalogDetail', 'providerSources', 'searchProviders', 'providerPresets', 'providerIcons',
      'providerUsageConfig', 'providerFormConfig',
      'discoverProviderModels', 'addProvider', 'updateProvider', 'removeProvider', 'providerUsage', 'testProviderUsage', 'saveProviderUsage', 'setDefaultProvider',
    ],
  },
  { namespace: 'config', service: 'config', methods: ['cwd', 'setCwd', 'export'] },
  { namespace: 'registry', service: 'registry', methods: ['catalog', 'setSources'] },
  {
    namespace: 'usage',
    service: 'lucky',
    methods: ['aggregate', 'session', 'requestLogs', 'providerStats', 'modelStats', 'trends'],
  },
]

export const REMOTE_NAMESPACES: readonly RemoteNamespace[] = [
  ...BASE_NAMESPACES,
  ...CORE_NAMESPACES,
  ...MEDIA_NAMESPACES,
  ...ORG_NAMESPACES,
  ...SESSION_NAMESPACES,
]

const inputCodec = {
  mode: 'strict' as const,
  typeSymbol: '@lucky/remote#Input',
  create: () => z.record(z.string(), z.unknown()),
}

const resultCodec = {
  mode: 'strict' as const,
  typeSymbol: '@lucky/remote#Result',
  create: () => z.unknown(),
}

export function createRemoteInfo(): TypertRemoteInfo {
  const methods: Record<string, TypertRemoteMethodSpec> = {}
  for (const ns of REMOTE_NAMESPACES) {
    for (const method of ns.methods) {
      methods[`${ns.namespace}/${method}`] = {
        service: ns.service,
        description: `${ns.namespace}.${method}`,
        invocation: { kind: 'direct' },
        parameters: [{
          name: 'input',
          description: 'method input object',
          source: 'json',
          codec: inputCodec,
          strictCodec: inputCodec,
        }],
        result: resultCodec,
      }
    }
  }
  return createTypertRemoteInfo({ package: REMOTE_PACKAGE, methods }, z)
}

/** The host-side contribution the lucky-host row registers on `ctx.typert`. */
export function createRemoteHostContribution(): TypertContribution {
  return {
    package: REMOTE_PACKAGE,
    face: 'host',
    schemas: [],
    model: { services: [], events: [], objects: [] },
    invocations: createRemoteInfo().descriptors,
  }
}

export function remoteDescriptors(): readonly InvocationDescriptor[] {
  return createRemoteInfo().descriptors
}

/** Bind one live Service instance as a Remote namespace receiver. */
export function bindRemoteService<T extends object>(
  service: T,
  serviceKey: string,
  namespace: string = serviceKey,
): T {
  const binding: TypertGatewayBinding = bindTypertRemote(service, serviceKey, { namespace })
  Object.defineProperty(service, 'typertRemote', { value: binding, configurable: true, enumerable: false })
  return service
}
