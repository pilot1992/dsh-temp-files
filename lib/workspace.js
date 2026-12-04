/**
 * Small readers for the two Host services this plugin treats as optional.
 *
 * Both helpers are total: a missing service or a session without a working
 * directory falls back to the session header, never to an exception.
 */

/** The effective working directory of one session, when known. */
export function workingDirectoryOf(ctx, session) {
  if (session === undefined || session === null) return undefined
  try {
    const service = ctx.get('workingDirectory')
    if (service !== undefined && typeof service.get === 'function') {
      const directory = service.get(session)
      if (typeof directory === 'string' && directory !== '') return directory
    }
  } catch {
    /* fall through to the header */
  }
  const cwd = session.header?.cwd
  return typeof cwd === 'string' && cwd !== '' ? cwd : undefined
}

/** A live session by id, when the Host still holds it. */
export function sessionOf(ctx, sessionId) {
  if (typeof sessionId !== 'string' || sessionId === '') return undefined
  try {
    const service = ctx.get('sessions')
    if (service === undefined || typeof service.get !== 'function') return undefined
    return service.get(sessionId)
  } catch {
    return undefined
  }
}
