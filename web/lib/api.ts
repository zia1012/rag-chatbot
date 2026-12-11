export const API_URL = process.env.NEXT_PUBLIC_API_URL;
const TOKEN_KEY = 'token';

// Wrong credentials also return 401. On these routes the 401 belongs to the login form, not to a session.
const LOGIN_ROUTES = ['/auth/login', '/auth/signup'];

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearToken(): void {
  localStorage.removeItem(TOKEN_KEY);
}

// Full page load on purpose. Next.js keeps the React state of pages you leave, so a client-side redirect would
// bring back the old form state. A reload also drops in-memory data from the old session, such as chat history.
export function goToLogin(): void {
  window.location.replace('/login');
}

// Every API call goes through here. It adds the bearer token. On a 401 from any other route, the session has
// ended, so it clears the token and sends the user to /login.
export async function apiFetch(
  path: string,
  options: { method?: 'GET' | 'POST' | 'DELETE'; body?: unknown } = {},
): Promise<Response> {
  if (!API_URL) throw new Error('NEXT_PUBLIC_API_URL is not set');

  const token = getToken();
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;

  let body: BodyInit | undefined;
  if (options.body instanceof FormData) {
    body = options.body; // The browser sets the multipart Content-Type, including the boundary.
  } else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }

  const res = await fetch(`${API_URL}${path}`, { method: options.method ?? 'GET', headers, body });

  if (res.status === 401 && !LOGIN_ROUTES.includes(path)) {
    clearToken();
    goToLogin();
  }
  return res;
}
