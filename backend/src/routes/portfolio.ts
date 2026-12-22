import { FastifyInstance } from 'fastify';
import { PUBLIC_ROUTE } from './access';
import * as resumeHandlers from './handlers/resumeHandlers';
import * as chatHandlers from './handlers/chatHandlers';
import * as fitcheckHandlers from './handlers/fitcheckHandlers';
import * as contactHandlers from './handlers/contactHandlers';
import { registerChatRoute } from './chatRateLimit';
import { registerFitcheckRoute } from './fitcheckRateLimit';
import { registerContactRoute } from './contactRateLimit';
import { registerPublicMcpRoutes } from './publicMcp';

/**
 * Public portfolio product.
 *
 * These routes back the personal portfolio site: resume
 * download, the AI assistant, the fit checker and the contact form, plus the
 * public MCP server (#205) for anyone's AI client. They are intentionally
 * unauthenticated.
 */
export async function registerPortfolioRoutes(app: FastifyInstance): Promise<void> {
  app.get('/resume', PUBLIC_ROUTE, resumeHandlers.resumeHandler);
  // Rate limited per client: every message is a model call.
  await registerChatRoute(app, chatHandlers.chatHandler);
  // Rate limited per client and capped per day: a request is one or two model calls.
  await registerFitcheckRoute(app, fitcheckHandlers.fitcheckHandler);
  // Rate limited per client and capped per day: every accepted request sends an email.
  await registerContactRoute(app, contactHandlers.contactHandler);
  // Rate limited per client, and searches capped per day: each one is an embedding.
  await registerPublicMcpRoutes(app);
}
