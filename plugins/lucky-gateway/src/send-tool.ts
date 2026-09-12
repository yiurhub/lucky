/** Gateway-send tool — the model's own way to push one message into a bound
 *  platform conversation. It registers on dsh's tool seam (`ctx.tools`), so a
 *  turn binds it like any other tool; the send rides the instance's adapter,
 *  which is the same path (transport retry policy, media handling) a reply
 *  takes. One instance, one message: no broadcast, no queue. */
import type { Context } from '@deepseek-ai/cordis';
import type { ToolCallView, ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { LuckyGatewayService } from './index.js';

const NAME = 'gateway_send';

const DESCRIPTION =
  'Send one message into a bound platform conversation (Telegram, Discord, …) as the bot — ' +
  'for reaching the user on the chat they talk to you from: a proactive notice, the result of ' +
  'long work, something they asked you to pass on. `text` may carry media the same way a reply ' +
  'does — markdown image syntax, a bare http(s) URL, or an absolute local path with a file ' +
  'extension; the platform delivers it through its own media API where that platform carries ' +
  'files, and otherwise the reference stays in the message text. The target is the gateway ' +
  'instance bound to this session unless you name another with `instance`. One instance, one ' +
  'message: this is not a broadcast.';

/** Argument schema — the plain JSON Schema a directly registered dsh tool
 *  declares (the same shape a converted lucky schema projects to). */
const PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    text: { type: 'string', description: 'The message to send, media references included.' },
    instance: { type: 'string', description: 'Gateway instance id; defaults to the instance bound to this session.' },
  },
  required: ['text'],
};

/** The gateway config face this tool reads: the instances that exist, and the
 *  session each one drives. */
interface GatewayConfigFace {
  platforms?: Record<string, { sessionId?: string }>;
}

/** The instance a send addresses: the named one, validated against the
 *  gateway's own config (so a wrong id costs a message, not a stray send),
 *  else the instance bound to the calling session. */
async function resolveInstance(
  service: LuckyGatewayService,
  explicit: string | undefined,
  agent: { id?: unknown } | undefined
): Promise<{ id: string } | { error: string }> {
  const platforms = ((await service.config()) as GatewayConfigFace)?.platforms ?? {};
  const ids = Object.keys(platforms);
  const known = ids.join(', ') || 'none';
  if (explicit) {
    return platforms[explicit] ? { id: explicit } : { error: `No gateway instance "${explicit}". Known: ${known}.` };
  }
  const bound = ids.find((id) => platforms[id]?.sessionId === String(agent?.id ?? ''));
  if (bound) return { id: bound };
  return { error: `This session is not bound to a gateway instance. Pass "instance": one of ${known}.` };
}

/** The tool definition: the gateway service resolves through the plugin's own
 *  ctx at call time, so the tool works whenever the engine does. */
function definition(ctx: Context): ToolDefinition {
  return {
    name: NAME,
    description: DESCRIPTION,
    parameters: PARAMETERS,
    output: {
      schema: {},
      render: (_args: unknown, value: unknown) => [{ type: 'text', text: String(value ?? '') }],
    },
    presentCall: (args: unknown): ToolCallView => {
      const label = String((args as { text?: unknown })?.text ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 60);
      return { card: 'generic', title: label ? `${NAME} (${label})` : NAME, kind: 'other' };
    },
    async execute(args, exec) {
      const { text, instance } = args as { text: string; instance?: string };
      const service = ctx.get('luckyGateway') as LuckyGatewayService | undefined;
      if (!service) return 'Error: the messaging gateway is not available.';
      const target = await resolveInstance(service, instance, exec.agent);
      if ('error' in target) return `Error: ${target.error}`;
      const result = await service.send(target.id, text);
      return result.success ? `Sent to ${target.id}.` : `Error: ${result.error ?? 'send failed'}`;
    },
  };
}

/** Register the tool. A name another plugin already owns keeps its slot — the
 *  same guard every lucky tool plugin applies. */
export function registerSendTool(ctx: Context): void {
  if (ctx.tools.get(NAME)) return;
  ctx.tools.register(definition(ctx));
}
