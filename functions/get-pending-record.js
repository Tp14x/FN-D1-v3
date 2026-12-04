import { ok, err, preflight, isOutstationMode, getNotifyMode, enforceOverdue, authUser, unauthorized } from './_shared.js';

export async function onRequestOptions() { return preflight(); }

export async function onRequestGet(context) {
  const { request, env } = context;
  const o = env.ALLOWED_ORIGIN;
  try {
    const url = new URL(request.url);
    const userId = await authUser(request, env, url.searchParams.get('userId'));
    if (!userId) return unauthorized(o);

    const notifyMode = await getNotifyMode(env);
    if (notifyMode === 'picker') await enforceOverdue(env, userId);

    const record = await env.DB.prepare(`
      SELECT id, car, mileage, reason, timestamp, name
      FROM records
      WHERE user_id = ? AND return_status = 'pending'
      ORDER BY timestamp DESC
      LIMIT 1
    `).bind(userId).first();

    const outstation = await isOutstationMode(env);
    return ok({ record: record || null, outstation, notify_mode: notifyMode }, o);
  } catch (e) {
    return err(e.message, 500, o);
  }
}
