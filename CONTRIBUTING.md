# Contributing to Krikbuzz Live

Use Node.js 24 and npm. Keep local development data separate from the public demo. See [SECURITY.md](SECURITY.md) for private vulnerability reporting.

## Local setup

1. Run `npm ci` in both `backend` and `frontend`.
2. Copy `backend/.env.example` to `backend/.env` and set `JWT_SECRET` to a unique random value of at least 32 bytes. The [README](README.md#run-locally) includes a generator.
3. Start `npm start` in `backend` and `npm run dev` in `frontend`. Open [localhost:5173](http://localhost:5173) and create a fan account.
4. Run `npm run seed:mock` in `backend` for two completed sample matches. The simulator already runs the live `demo` match. No provider key is needed for local development.

## Before opening a pull request

| Location | Command | Coverage |
|---|---|---|
| Backend | `npm test -- --runInBand` | OpenAPI, SQLite, HTTP, WebSocket, auth, scoring, AI adapters and backups |
| Frontend | `npm test` | Utility, React component and integration tests |
| Frontend | `npm run lint` | Static checks |
| Frontend | `npm run test:proxy` | Vite API, cookie and WebSocket forwarding |
| Frontend | `npm run test:e2e` | Chromium installation, production build and browser flows |

The backend suite uses in-memory SQLite. To include the two Redis integration cases, start a local Redis service and set `TEST_REDIS_URL` to its URL. The [CI workflow](.github/workflows/ci.yml) supplies Redis and exercises both Compose builds.

- Keep PRs focused and include a regression case for a repaired behavior. Include screenshots for visual changes and check keyboard navigation and reduced motion.
- Preserve the public routes and message shapes in [API.md](API.md). Update [the OpenAPI definition](backend/openapi.js) when changing the HTTP contract.
- Use repeatable fixtures for scoring, replay and provider responses. Exercise database changes against both a fresh database and a disposable copy of an older schema.
- Commit package lockfiles with dependency updates. Review staged files for local environment files, database sidecars, backups, keys, logs and browser traces.
- Describe the change, the commands actually run, and any skipped checks. Include only synthetic test data in screenshots and logs.
