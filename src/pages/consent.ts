import { AUTH_BASE_PATH } from '../env';

/**
 * Minimal `/consent` page. better-auth redirects here (still signed query,
 * see `renderLoginPage`) with `client_id`, `scope`, `claims`, and `code`
 * query params once a session exists but the client needs consent. Accept
 * or Deny both `POST ${AUTH_BASE_PATH}/oauth2/consent` with
 * `{ accept, oauth_query }` (the full original query string, per
 * better-auth's contract -- see `docs/research/mcp-hub.md`), `Accept:
 * application/json` to get `{ redirect_uri | url }` back instead of a 302,
 * then navigates there itself.
 */
export function renderConsentPage(): Response {
	const html = `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Personal Hub — Consent</title>
<style>
  body { font-family: system-ui, sans-serif; max-width: 420px; margin: 10vh auto; padding: 0 1rem; color: #1a1a1a; }
  h1 { font-size: 1.25rem; }
  .client { font-weight: 600; word-break: break-all; }
  ul { padding-left: 1.25rem; }
  .actions { display: flex; gap: 0.75rem; margin-top: 1.5rem; }
  button { flex: 1; padding: 0.6rem; font-size: 1rem; cursor: pointer; }
  #accept { background: #1a73e8; color: white; border: none; }
  #deny { background: #eee; border: 1px solid #ccc; }
  .error { color: #b00020; margin-top: 1rem; font-size: 0.9rem; white-space: pre-wrap; }
</style>
</head>
<body>
  <h1>Запрос доступа</h1>
  <p>Приложение <span class="client" id="client_id">...</span> запрашивает доступ со следующими правами:</p>
  <ul id="scopes"></ul>
  <div class="actions">
    <button id="deny">Отклонить</button>
    <button id="accept">Разрешить</button>
  </div>
  <div class="error" id="error"></div>
  <script>
    const AUTH_BASE_PATH = ${JSON.stringify(AUTH_BASE_PATH)};
    const params = new URLSearchParams(window.location.search);
    document.getElementById('client_id').textContent = params.get('client_id') || '(unknown)';
    const scopesEl = document.getElementById('scopes');
    const scopes = (params.get('scope') || '').split(' ').filter(Boolean);
    if (scopes.length === 0) {
      const li = document.createElement('li');
      li.textContent = '(no scopes requested)';
      scopesEl.appendChild(li);
    } else {
      for (const scope of scopes) {
        const li = document.createElement('li');
        li.textContent = scope;
        scopesEl.appendChild(li);
      }
    }

    const errorEl = document.getElementById('error');

    async function respond(accept) {
      errorEl.textContent = '';
      try {
        const res = await fetch(AUTH_BASE_PATH + '/oauth2/consent', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ accept, oauth_query: window.location.search.slice(1) }),
        });
        const body = await res.json().catch(() => ({}));
        const dest = body?.redirect_uri || body?.url;
        if (!res.ok || !dest) {
          errorEl.textContent = body?.message || ('Ошибка (' + res.status + ')');
          return;
        }
        window.location.href = dest;
      } catch (err) {
        errorEl.textContent = 'Сетевая ошибка: ' + String(err);
      }
    }

    document.getElementById('accept').addEventListener('click', () => respond(true));
    document.getElementById('deny').addEventListener('click', () => respond(false));
  </script>
</body>
</html>`;
	return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}
