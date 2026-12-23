const dsn = process.env.SENTRY_DSN;
const sentry = dsn && process.env.NODE_ENV !== 'test' ? require('@sentry/node') : null;

function sanitize(event) {
  const values = event.exception?.values?.map(error => ({
    type: error.type, value: 'Application error',
    stacktrace: { frames: (error.stacktrace?.frames || []).map(frame => ({
      filename: frame.filename?.split(/[\\/]/).at(-1), lineno: frame.lineno, colno: frame.colno
    })) }
  }));
  return {
    event_id: event.event_id, timestamp: event.timestamp, platform: event.platform, level: event.level,
    environment: event.environment, tags: { component: event.tags?.component || 'server' },
    ...(values ? { exception: { values } } : { message: 'Application monitoring alert' })
  };
}

if (sentry) sentry.init({
  dsn, sendDefaultPii: false, defaultIntegrations: false,
  environment: process.env.NODE_ENV || 'development', beforeSend: sanitize
});

function report(component, error) {
  console.error(component, 'failed');
  sentry?.captureException(error, { tags: { component } });
}

function alert(component) {
  console.warn(component);
  sentry?.captureMessage('Application monitoring alert', { level: 'warning', tags: { component } });
}

module.exports = { report, alert, sanitize };
