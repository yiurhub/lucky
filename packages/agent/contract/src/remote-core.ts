import type { RemoteNamespace } from './remote.js'

export const CORE_NAMESPACES: readonly RemoteNamespace[] = [
  {
    namespace: 'plugins',
    service: 'lucky',
    methods: ['list', 'search'],
  },
  {
    namespace: 'pluginManager',
    service: 'lucky',
    methods: [
      'listBundles', 'listPlugins', 'inspect', 'installBundle', 'cancelInstall', 'waitForInstall',
      'setBundleEnabled', 'setPluginEnabled', 'removeBundle', 'listVersions', 'updateBundle',
      'registries', 'readBundleDetail',
    ],
  },
  { namespace: 'pluginInventory', service: 'lucky', methods: ['list'] },
  { namespace: 'pluginRegistryProbe', service: 'lucky', methods: ['fastest'] },
  { namespace: 'theme', service: 'lucky', methods: ['get', 'set'] },
  { namespace: 'locale', service: 'lucky', methods: ['get', 'set'] },
  { namespace: 'model', service: 'lucky', methods: ['list'] },
  { namespace: 'dsh', service: 'lucky', methods: ['info', 'modelCatalog', 'restart'] },
  { namespace: 'agentUpdate', service: 'lucky', methods: ['get', 'check', 'prepare', 'apply'] },
  { namespace: 'tray', service: 'lucky', methods: ['menu', 'click'] },
]
