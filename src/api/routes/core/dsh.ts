import { Hono } from "hono";
import { getDshHostState } from "@/dsh/host.js";

const app = new Hono();

/** dsh host info: ready state, dynamically allocated port, version.
 *  The agents window polls this endpoint to get the actual port to loadURL. */
app.get("/info", (c) => {
  const state = getDshHostState();
  return c.json(state);
});

export default app;
