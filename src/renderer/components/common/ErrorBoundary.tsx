import React from 'react';

export interface ErrorBoundaryProps {
  children: React.ReactNode;
  retryLabel?: string;
  onError?: (error: Error) => void;
}

/** Shows what went wrong in place of its children; the button mounts them again */
export class ErrorBoundary extends React.Component<ErrorBoundaryProps, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('[ErrorBoundary]', error, info.componentStack);
    this.props.onError?.(error);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div role="alert" data-testid="error-boundary" style={{ flex: 1, padding: 24, overflow: 'auto' }}>
        <h3 style={{ marginTop: 0 }}>Something went wrong here</h3>
        <pre style={{ whiteSpace: 'pre-wrap' }}>{error.message}</pre>
        <button type="button" className="dialog-btn-primary" onClick={() => this.setState({ error: null })}>
          {this.props.retryLabel ?? 'Reload'}
        </button>
      </div>
    );
  }
}
