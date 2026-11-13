import { Component, type ErrorInfo, type ReactNode } from 'react';

/** Sem isto, um erro de renderização desmonta a árvore inteira e a janela fica em branco. */
export class CrashBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Erro na interface', error, info.componentStack);
  }

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="crash-screen" role="alert">
        <h1>Ocorreu um erro na tela</h1>
        <pre>{error.message}</pre>
        <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
          Recarregar
        </button>
      </div>
    );
  }
}
