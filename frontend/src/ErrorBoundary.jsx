import { Component } from 'react';

export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    this.props.onError?.(error, info);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <main className="mc mc-wrap mc-main" role="alert">
        <section className="mc-panel p-6 space-y-3">
          <h1 className="text-xl font-bold">Something went wrong</h1>
          <p className="mc-muted">Krikbuzz Live hit an unexpected rendering error. You can retry without losing your saved scorecard.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="mc-button mc-button-primary" onClick={() => this.setState({ error: null })}>
              Try again
            </button>
            <button type="button" className="mc-button mc-button-secondary" onClick={() => window.location.reload()}>
              Reload page
            </button>
          </div>
        </section>
      </main>
    );
  }
}
