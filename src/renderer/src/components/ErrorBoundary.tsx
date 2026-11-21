import { Component, useState, type ErrorInfo, type ReactNode } from 'react';
import { errorDetails } from '../errorDetails';

/**
 * What the owner sees instead of a blank window when a screen fails to draw (final review M1, Ruling KK item 7): what
 * happened in plain words, a way back to Runs, and the error's details to copy and send on.
 */
export function ErrorPanel({ details, onBack }: { details: string; onBack: () => void }) {
  const [copied, setCopied] = useState<string | null>(null);
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(details);
      setCopied('Copied.');
    } catch {
      setCopied("Couldn't copy. Open the details below, select them and press Ctrl+C.");
    }
  };
  return (
    <section className="error-panel" data-testid="error-panel">
      <div className="page-head"><h2 className="page-title" tabIndex={-1}>Something went wrong</h2></div>
      <p className="error-panel__text">This screen couldn&apos;t be shown. Your runs and their files are not affected.</p>
      <div className="error-panel__actions">
        <button type="button" className="btn btn--primary" onClick={onBack}>Back to Runs</button>
        <button type="button" className="btn" onClick={() => void copy()}>Copy error details</button>
        <span role="status" className="note">{copied}</span>
      </div>
      <details className="error-panel__details">
        <summary>Error details</summary>
        <pre>{details}</pre>
      </details>
    </section>
  );
}

interface Props {
  /** Which screen is shown: a new one clears the panel. */
  screen: string;
  onBack: () => void;
  children: ReactNode;
}
interface State { error: unknown; componentStack: string | null }

/** Catches an error thrown while a screen draws and shows ErrorPanel in its place, until the owner goes to another screen. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, componentStack: null };

  static getDerivedStateFromError(error: unknown): Pick<State, 'error'> {
    return { error: error ?? new Error('Unknown error') };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error('A screen failed to draw:', error);
    this.setState({ componentStack: info.componentStack ?? null });
  }

  componentDidUpdate(prev: Props): void {
    if (prev.screen !== this.props.screen && this.state.error !== null) this.setState({ error: null, componentStack: null });
  }

  private readonly back = (): void => {
    this.setState({ error: null, componentStack: null });
    this.props.onBack();
  };

  render(): ReactNode {
    if (this.state.error === null) return this.props.children;
    return <ErrorPanel details={errorDetails(this.state.error, this.state.componentStack, this.props.screen)} onBack={this.back} />;
  }
}
