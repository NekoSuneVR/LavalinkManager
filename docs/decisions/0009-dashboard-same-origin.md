# 9. The dashboard runs in the browser and shares one address with the API

**Why:** The API is used by the dashboard, scripts and agents, so it must check everything itself. A second server-side layer with its own data access would be one more place for permission mistakes, and uses more memory.

**Decision:**

- Pages load their data from `/api/v1` in the browser. Next.js serves the pages and passes `/api` on to the API, including the WebSocket.
- One address means cookies can be `SameSite`, CORS stays off, and the API can refuse any change that comes from another address.
- Scripts need a nonce that is new for each page. Inline styles are allowed, because the menu, dialog and toast libraries need them.

**Consequences:** Next.js stores the API address when it is built (`LM_API_URL`). Container images must therefore use a fixed service name. A reverse proxy may also send `/api` straight to the API.
