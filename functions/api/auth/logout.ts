import { clearSession, jsonResponse } from '../../_lib/auth';
import type { PagesHandler } from '../../_lib/types';

export const onRequestPost: PagesHandler = async ({ request, env }) => {
  const clearCookie = await clearSession(env.DB, request);
  const headers = new Headers();
  headers.append('Set-Cookie', clearCookie);
  return jsonResponse({ authenticated: false }, 200, headers);
};
