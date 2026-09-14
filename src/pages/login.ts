import { AUTH_BASE_PATH } from '../env';

/**
 * Minimal `/login` page. better-auth's OAuth provider redirects here with
 * the *entire* original `/oauth2/authorize` query string appended (signed,
 * see `docs/research/mcp-hub.md`) whenever the user isn't authenticated yet.
 *
 * Flow: sign in via better-auth's `POST ${AUTH_BASE_PATH}/sign-in/email`
 * (sets the session cookie), then bounce back to
 * `${AUTH_BASE_PATH}/oauth2/authorize?<original query, unchanged>` so
 * better-auth resumes the OAuth flow now that a session exists (to consent,
 * or straight to the redirect_uri if the client is pre-approved).
 */
export function renderLoginPage(): Response {
	const html = `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Personal Hub — Login</title>
<style>
  body { font-family: system-ui, sans-serif; max-width: 360px; margin: 10vh auto; padding: 0 1rem; color: #1a1a1a; }
  h1 { font-size: 1.25rem; }
  label { display: block; margin-top: 1rem; font-size: 0.9rem; }
  input { width: 100%; padding: 0.5rem; margin-top: 0.25rem; box-sizing: border-box; font-size: 1rem; }
  button { margin-top: 1.5rem; width: 100%; padding: 0.6rem; font-size: 1rem; cursor: pointer; }
  .error { color: #b00020; margin-top: 1rem; font-size: 0.9rem; white-space: pre-wrap; }
</style>
</head>
<body>
  <h1>Вход в Personal Hub</h1>
  <form id="login-form">
    <label>Email<input type="email" name="email" autocomplete="username" required /></label>
    <label>Пароль<input type="password" name="password" autocomplete="current-password" required /></label>
    <button type="submit">Войти</button>
    <div class="error" id="error"></div>
  </form>
  <script>
    const AUTH_BASE_PATH = ${JSON.stringify(AUTH_BASE_PATH)};
    const form = document.getElementById('login-form');
    const errorEl = document.getElementById('error');
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      errorEl.textContent = '';
      const data = new FormData(form);
      const email = data.get('email');
      const password = data.get('password');
      try {
        const res = await fetch(AUTH_BASE_PATH + '/sign-in/email', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ email, password }),
        });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          errorEl.textContent = body?.message || ('Ошибка входа (' + res.status + ')');
          return;
        }
        // Resume the OAuth flow with the exact query better-auth redirected
        // us here with (client_id, redirect_uri, scope, state, exp, sig...).
        window.location.href = AUTH_BASE_PATH + '/oauth2/authorize' + window.location.search;
      } catch (err) {
        errorEl.textContent = 'Сетевая ошибка: ' + String(err);
      }
    });
  </script>
</body>
</html>`;
	return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}
