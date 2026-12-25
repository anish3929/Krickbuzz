const dsn = import.meta.env.VITE_SENTRY_DSN;
const sdk = dsn ? import('@sentry/react').then(sentry => {
  sentry.init({
    dsn, defaultIntegrations: false, sendDefaultPii: false,
    beforeSend(event) {
      return {
        event_id: event.event_id, timestamp: event.timestamp, level: event.level,
        platform: event.platform, environment: event.environment,
        exception: { values: event.exception?.values?.map(error => ({
          type: error.type, value: 'Client error',
          stacktrace: { frames: (error.stacktrace?.frames || []).map(frame => ({
            filename: frame.filename?.split('?')[0].split('/').at(-1), lineno: frame.lineno, colno: frame.colno
          })) }
        })) }
      };
    }
  });
  return sentry;
}).catch(() => null) : null;

export function reportError(error) {
  if (sdk) void sdk.then(sentry => sentry?.captureException(error));
  else console.error('Client rendering failed');
}

if (sdk) {
  window.addEventListener('error', event => reportError(event.error));
  window.addEventListener('unhandledrejection', event => reportError(event.reason));
}
