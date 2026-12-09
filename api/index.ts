import type { IncomingMessage, ServerResponse } from 'node:http';
import { getSlotixApp } from '../server.ts';

/**
 * Vercel serverless entry point.
 *
 * All `/api/*` requests are rewritten here by vercel.json. The Express app is
 * created once per function instance and handles the request without ever
 * binding a port or starting the local Python ANPR worker.
 */
export default async function handler(req: IncomingMessage, res: ServerResponse) {
  const app = await getSlotixApp();
  return app(req as Parameters<typeof app>[0], res as Parameters<typeof app>[1]);
}
