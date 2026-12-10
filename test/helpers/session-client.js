export function createSessionFetch() {
  let cookieHeader = '';
  return async function apiFetch(url, options = {}) {
    const headers = new Headers(options.headers || {});
    if (cookieHeader && !headers.has('cookie')) {
      headers.set('cookie', cookieHeader);
    }
    const res = await fetch(url, { ...options, headers });
    const setCookies =
      typeof res.headers.getSetCookie === 'function'
        ? res.headers.getSetCookie()
        : res.headers.get('set-cookie')
          ? [res.headers.get('set-cookie')]
          : [];
    for (const raw of setCookies) {
      const pair = String(raw).split(';')[0].trim();
      if (pair.startsWith('tmh_sid=')) {
        cookieHeader = pair;
      }
    }
    return res;
  };
}
