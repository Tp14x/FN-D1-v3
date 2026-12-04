import { cors, ok, preflight, authUser } from './_shared.js';

export async function onRequestOptions() { return preflight(); }

export async function onRequestPost(context) {
  const { request, env } = context;
  context.waitUntil((async () => {
    try {
      const data = await request.clone().json();
      const uid = await authUser(request, env, data.userId);
      if (uid) {
        await env.DB.prepare('UPDATE users SET updated_at = ? WHERE user_id = ?')
          .bind(new Date().toISOString(), uid).run();
      }
    } catch (_) {}
  })());
  return ok({ success: true }, env.ALLOWED_ORIGIN);
}

export async function onRequestGet(context) {
  return ok({ status: 'ok' }, context.env.ALLOWED_ORIGIN);
}
