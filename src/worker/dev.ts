// Only for `wrangler dev src/worker/dev.ts`. Everyone counts as signed in, but only on this computer.
// Never deployed: wrangler.jsonc points at index.ts, which doesn't import this file.
import { createApp, type AppEnv } from "./app.ts";
import { HttpError } from "./http.ts";

export default createApp<AppEnv>({
  async authenticate(request) {
    const { hostname } = new URL(request.url);
    if (hostname !== "localhost" && hostname !== "127.0.0.1") throw new HttpError(403, "The development server only works on this computer.");
    return true;
  },
});
