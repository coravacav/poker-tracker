import { Component } from "react";
import type { ReactNode } from "react";
import { exportFullBackup } from "../state/backup";
import { loadSavedGameState } from "../state/persistence";

type AppErrorBoundaryProps = {
  children: ReactNode;
  onReload?: () => void;
};

type AppErrorBoundaryState = {
  hasError: boolean;
  backupBusy: boolean;
  backupMessage: string | null;
  backupFailed: boolean;
};

/**
 * Top-level fallback for uncaught render errors. Keeps saved games reachable
 * via a one-click full backup even if the UI cannot render.
 */
export class AppErrorBoundary extends Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
  state: AppErrorBoundaryState = {
    hasError: false,
    backupBusy: false,
    backupMessage: null,
    backupFailed: false
  };

  static getDerivedStateFromError(): Partial<AppErrorBoundaryState> {
    return { hasError: true };
  }

  private handleReload = () => {
    if (this.props.onReload) {
      this.props.onReload();
      return;
    }
    window.location.reload();
  };

  private handleDownloadBackup = async () => {
    if (this.state.backupBusy) return;
    this.setState({ backupBusy: true, backupMessage: null, backupFailed: false });
    try {
      const currentGame = loadSavedGameState();
      await exportFullBackup(currentGame);
      this.setState({
        backupBusy: false,
        backupMessage: "Backup downloaded.",
        backupFailed: false
      });
    } catch {
      this.setState({
        backupBusy: false,
        backupMessage: "Could not create a backup file on this device.",
        backupFailed: true
      });
    }
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <main className="guest-join-page">
        <section className="panel guest-join-card" role="alert">
          <p className="eyebrow">Poker Tracker</p>
          <h1>Something went wrong</h1>
          <p>
            Something went wrong displaying Poker Tracker. Your saved games on this device were not deleted.
          </p>
          <div className="export-row-files">
            <button className="primary-button" type="button" onClick={this.handleReload}>
              Reload page
            </button>
            <button
              className="text-button"
              type="button"
              disabled={this.state.backupBusy}
              onClick={() => void this.handleDownloadBackup()}
            >
              {this.state.backupBusy ? "Preparing backup…" : "Download backup"}
            </button>
          </div>
          {this.state.backupMessage ? (
            <p className={this.state.backupFailed ? "inline-error" : "inline-hint"} role="status">
              {this.state.backupMessage}
            </p>
          ) : null}
        </section>
      </main>
    );
  }
}
