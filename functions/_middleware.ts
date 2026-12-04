import { jsonResponse } from './_lib/auth';
import { applySecurityHeaders, checkMutationSecurity } from './_lib/security';
import type { PagesHandler } from './_lib/types';

export const onRequest: PagesHandler = async (context) => {
  const url = new URL(context.request.url);
  if (url.pathname.startsWith('/api/')) {
    const block = checkMutationSecurity(context.request);
    if (block) {
      return applySecurityHeaders(jsonResponse({ error: block.error }, block.status));
    }
  }

  const response = await context.next();
  return applySecurityHeaders(response);
};
