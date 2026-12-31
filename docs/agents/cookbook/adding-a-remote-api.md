# Cookbook: adding a remote API method

1. Declare the namespace/method in `@lucky/agent-contract/remote-core.ts` (`REMOTE_NAMESPACES`) with its service+method mapping; add input/output types to the contract package.
2. Implement the handler in `packages/api/server/src/rpc/<group>.ts` (`handlers.ts`, `core.ts`, `session.ts`, `chat.ts`, `org.ts`, `media.ts`, `usage.ts`), validating `input` with a Zod schema in `schemas.ts`. Delegate to the contract service or lucky package; return plain JSON.
3. Register the handler in the group's exported table (and the endpoint check resolves through `REMOTE_NAMESPACES`).
4. Client side: add the typed call in `packages/client/runtime/src/apis/<domain>.ts` using the Remote client (`invoke` / `invokeOrNull` → `POST /api/<namespace>/<method>`); re-export from the api barrel when other packages use it.
5. Add a handler test (`packages/api/server/tests/`) covering success and a rejected input, plus a client-side unit test if the API client transforms data.
6. Update the owning README pair and `docs/api/contracts.md`; run `pnpm typecheck`, targeted vitest, `pnpm build:plugins`, and `pnpm build:web` if browser code changed.
