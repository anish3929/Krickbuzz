let registration;

export function serviceWorker() {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return Promise.resolve(null);
  if (!registration) {
    registration = navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready).catch(error => {
      registration = undefined;
      throw error;
    });
  }
  return registration;
}
