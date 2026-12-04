export async function exchangeWorkbenchHostCookie(target: URL, upstream: URL): Promise<{ documentUrl: URL; cookie: string }> {
  const tokens = target.searchParams.getAll('token')
  if (target.origin !== upstream.origin || target.pathname !== '/workbench' || target.username || target.password
    || target.hash || target.searchParams.size !== 2 || tokens.length !== 1 || !tokens[0]
    || !/^[A-Za-z0-9_-]{40,64}$/u.test(target.searchParams.get('workbench') ?? '')) {
    throw new Error('workbench-upstream-entry-invalid')
  }
  const login = new URL('/', upstream)
  login.searchParams.set('token', tokens[0])
  const response = await fetch(login, { redirect: 'manual', signal: AbortSignal.timeout(10_000) })
  await response.body?.cancel()
  const cookie = response.headers.getSetCookie().map(value => value.split(';', 1)[0]).filter(Boolean).join('; ')
  if (response.status !== 303 || !cookie) throw new Error('workbench-upstream-auth-cookie-missing')
  const documentUrl = new URL(target)
  documentUrl.searchParams.delete('token')
  return { documentUrl, cookie }
}
