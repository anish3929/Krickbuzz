# Security

Report vulnerabilities privately using **Security → Advisories → Report a vulnerability** on the hosted repository. Include the affected revision, impact, and relevant environment details. Keep credentials, user data, and production logs out of reports.

## Before opening the repository or a deployment

- Enable private vulnerability reporting, secret scanning, push protection, and dependency alerts. Scan the staged files and reachable Git history. Rotate any exposed credentials.
- Set a unique `JWT_SECRET` and rotate any deployment that previously used the example. Store real environment files, SQLite databases and sidecars, and backups outside version control.
- Keep API and WebSocket traffic behind HTTPS. Set the public origin and configure proxy trust for the actual deployment. Use a persistent volume and a single backend process.
- Set an AI provider key for production chat moderation. Chat fails closed if moderation is unavailable. Inform users that submitted chat text is sent to the moderation provider.
- Keep Redis private and configure authentication or TLS as appropriate. Keep the VAPID private key and stored push subscriptions private. Notifications contain public match scores only.
- Restrict backup storage to the service account. Treat backups as sensitive because they contain user records and push subscriptions. Verify restore into a separate path before switching databases.
- Run CI on pull requests with read-only permissions and without deployment credentials. Keep deployment workflows and credentials restricted to trusted branches.
