import type { RemoteNamespace } from './remote.js'

export const ORG_NAMESPACES: readonly RemoteNamespace[] = [
  {
    namespace: 'personas',
    service: 'personas',
    methods: ['list', 'create', 'update', 'deletePersona', 'setAvatar'],
  },
  {
    namespace: 'permissions',
    service: 'permissions',
    methods: ['list', 'add', 'delete', 'match', 'getMode', 'setMode'],
  },
  {
    namespace: 'memory',
    service: 'memory',
    methods: ['search', 'distill', 'graph'],
  },
  {
    namespace: 'gateway',
    service: 'gateway',
    methods: [
      'status', 'logs', 'getConfig', 'setConfig', 'reconnect',
      'setSession', 'getCredential', 'setCredential', 'send', 'resetSession',
    ],
  },
]
