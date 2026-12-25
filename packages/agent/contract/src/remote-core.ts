import type { RemoteNamespace } from './remote.js'

export const CORE_NAMESPACES: readonly RemoteNamespace[] = [
  {
    namespace: 'plugins',
    service: 'lucky',
    methods: ['list', 'inspect', 'select', 'builds', 'allowBuilds', 'search', 'installPlugin', 'removePlugin', 'update', 'versions'],
  },
  { namespace: 'theme', service: 'lucky', methods: ['get', 'set'] },
  { namespace: 'model', service: 'lucky', methods: ['list'] },
  { namespace: 'dsh', service: 'lucky', methods: ['info', 'modelCatalog', 'restart'] },
  { namespace: 'agentUpdate', service: 'lucky', methods: ['get', 'check', 'prepare', 'apply'] },
  { namespace: 'tray', service: 'lucky', methods: ['menu', 'click'] },
]
