// The server verifies the signature; the browser only reads the expiry time.
export function sessionExpiry(token: string): number | null {
  try {
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const { exp } = JSON.parse(atob(payload + '='.repeat((4 - payload.length % 4) % 4)));
    return typeof exp === 'number' ? exp * 1000 : null;
  } catch {
    return null;
  }
}

export function isSessionExpired(token: string, now = Date.now()) {
  const expiry = sessionExpiry(token);
  return expiry !== null && expiry <= now;
}

// Every API sent this session's token answers 401 only when the session is invalid.
// Requests without that token (the login form, an older session) are ignored.
export function isSessionRejected(status: number | undefined, authorization: unknown, token: string) {
  return status === 401 && authorization === `Bearer ${token}`;
}
