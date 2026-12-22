/**
 * 对来自 DSH WebServer 的请求执行 fail-closed 鉴权。
 * 兼容 DSH 0.3+ 路由级 peer 透传及旧版本 connection.admit 兜底。
 */
export function admitRequest(ctx, req, peer) {
  if (peer) return { peer }
  const connection = ctx && typeof ctx.get === 'function' ? ctx.get('connection') : null
  if (!connection || typeof connection.admit !== 'function') return { rejection: 401 }
  try {
    const admission = connection.admit(req)
    if (admission && admission.peer) return { peer: admission.peer }
    return { rejection: (admission && admission.rejection) || 401 }
  } catch {
    return { rejection: 401 }
  }
}
