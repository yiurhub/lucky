import type { RemoteNamespace } from './remote.js'

export const MEDIA_NAMESPACES: readonly RemoteNamespace[] = [
  {
    namespace: 'live2d',
    service: 'lucky',
    methods: ['listModels', 'model', 'getPrompt', 'setPrompt', 'dispatch'],
  },
  {
    namespace: 'tts',
    service: 'lucky',
    methods: [
      'listEngines', 'createEngine', 'updateEngine', 'deleteEngine',
      'listVoices', 'addVoice', 'updateVoice', 'deleteVoice',
      'getDecoders', 'setDecoder', 'installFfmpeg', 'synthesize',
    ],
  },
  {
    namespace: 'references',
    service: 'lucky',
    methods: ['listFileReferences', 'listSessionReferences', 'listCommands'],
  },
]
