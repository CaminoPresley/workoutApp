// What runs in production.
import { authenticateWithAccess } from "./access.ts";
import { createApp } from "./app.ts";

export default createApp({ authenticate: authenticateWithAccess });
