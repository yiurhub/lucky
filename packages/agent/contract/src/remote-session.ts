import type { RemoteNamespace } from './remote.js'

export const SESSION_NAMESPACES: readonly RemoteNamespace[] = [
  {
    namespace: 'sessions',
    service: 'sessions',
    methods: [
      'list', 'active', 'get', 'history', 'messages', 'stats', 'usage', 'create', 'bind',
      'getPersona', 'setPersona', 'delete', 'setModel', 'setEffort', 'reset',
      'deleteMessage', 'truncate', 'replaceMessage',
    ],
  },
  {
    namespace: 'agents',
    service: 'agents',
    methods: ['list', 'get', 'create', 'update', 'setCwd', 'delete'],
  },
  {
    namespace: 'chat',
    service: 'lucky',
    methods: ['send', 'attach', 'cancel'],
  },
]
