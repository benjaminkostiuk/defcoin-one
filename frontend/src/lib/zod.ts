// Import Zod from here. By default it builds validators with `new Function`, which the
// Content-Security-Policy in vercel.json blocks. This must run before any schema is made.
import * as z from "zod";

z.config({ jitless: true });

export { z };
