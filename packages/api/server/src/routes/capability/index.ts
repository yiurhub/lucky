/** capability/ — tools / skills / mcp / tts / live2d. Capability endpoints
 *  expose the agent's runtime surface (which tools/skills exist, what MCP
 *  servers are connected, TTS provider health, live2d config). Mounted at
 *  /api/v1/{tools,skills,mcp,tts,live2d}. */
import { Hono } from 'hono'
import toolsRoute from './tools.js'
import skillsRoute from './skills.js'
import mcpRoute from './mcp.js'
import ttsRoute from './tts.js'
import ttsDecodersRoute from './tts-decoders.js'
import live2dRoute from './live2d.js'
import referencesRoute from './references.js'

export const capabilityRouter = new Hono()
capabilityRouter.route('/api/v1/tools', toolsRoute)
capabilityRouter.route('/api/v1/skills', skillsRoute)
capabilityRouter.route('/api/v1/mcp', mcpRoute)
capabilityRouter.route('/api/v1/tts', ttsRoute)
// The decoder rows carry their own `/tts/decoders` paths, so they mount on the
// version root the way `references` does, not under the tts router.
capabilityRouter.route('/api/v1', ttsDecodersRoute)
capabilityRouter.route('/api/v1/live2d', live2dRoute)
capabilityRouter.route('/api/v1', referencesRoute)
