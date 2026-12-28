import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { formatUserError, isQuotaExceededError } from '@/src/lib/firebase';

interface State {
  hasError: boolean;
  isQuota: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { hasError: false, isQuota: false, message: '' };

  static getDerivedStateFromError(error: Error): State {
    const isQuota = isQuotaExceededError(error);
    return {
      hasError: true,
      isQuota,
      message: formatUserError(error, 'An unexpected error occurred. Please reload and try again.'),
    };
  }

  componentDidCatch(error: Error): void {
    console.error('Quizzer ErrorBoundary caught:', error);
  }

  handleReload = (): void => {
    this.setState({ hasError: false, isQuota: false, message: '' });
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A] flex items-center justify-center p-6">
          <div className="max-w-lg w-full border border-[#E2E8F0] bg-white rounded-xl p-8 shadow-sm">
            <div className="flex items-center gap-3 text-amber-700 mb-4">
              <AlertTriangle className="w-5 h-5 shrink-0" aria-hidden="true" />
              <h1 className="text-lg font-semibold text-[#0F172A]">
                {this.state.isQuota ? 'Daily database limit reached' : 'Something went wrong'}
              </h1>
            </div>
            <p className="text-sm text-[#475569] leading-relaxed mb-6 break-words">
              {this.state.message}
            </p>
            <button
              onClick={this.handleReload}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#4F46E5] hover:bg-[#4338CA] text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
              Reload Quizzer
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
