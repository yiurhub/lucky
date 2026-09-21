import { cors } from 'hono/cors'

/** CORS for the Lucky API. It listens on every interface (the mobile shell and
 *  the gateway's webhooks reach it over the network) and carries no
 *  authentication, so `*` here is the same posture as the API itself: a caller
 *  that can reach the port can call it. Anything that must not be reachable
 *  from off the machine checks the peer itself — `/shutdown` does. */
export const corsMiddleware = cors()
