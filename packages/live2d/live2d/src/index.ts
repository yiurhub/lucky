/** Browser-safe entry for the Live2D contract: the stage tool declarations and
 *  the persona → installed-model matching rule. Node-only model resolution
 *  stays on `@lucky/live2d/models.js`, so importing this entry pulls in no
 *  filesystem module. */
export * from './persona-model.js'
export * from './tools.js'
export type { RuntimeModel, StageController } from './stage-types.js'
