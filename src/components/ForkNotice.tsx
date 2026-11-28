// src/components/ForkNotice.tsx
import { useRef, useState } from "react";
import { GitFork, ExternalLink, HardDrive, Bug, X } from "lucide-react";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import {
  FORK_ISSUES_URL,
  FORK_REPO_URL,
  UPSTREAM_REPO_URL,
  UPSTREAM_SITE_URL,
} from "@/constants/buildConfig";

/**
 * Replaces the account menu in builds where AUTH_ENABLED is false.
 *
 * This fork has no backend, so instead of a sign-in dialog the header explains
 * what this build is, credits the original project, and points bug reports at
 * the fork's own tracker.
 */
export function ForkNotice() {
  const [open, setOpen] = useState(false);
  const modalRef = useRef<HTMLDivElement>(null);

  useFocusTrap(modalRef, {
    isActive: open,
    onEscape: () => setOpen(false),
  });

  const handleBackdropClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.target === e.currentTarget) setOpen(false);
  };

  const linkClass =
    "flex items-center gap-2 text-nvidia-green hover:text-green-400 transition-colors";

  return (
    <div className="relative">
      <button
        onClick={() => setOpen(true)}
        data-testid="fork-notice-btn"
        className="flex items-center gap-1.5 text-sm text-gray-400 hover:text-white transition-colors px-2 py-1 rounded hover:bg-gray-700"
        title="About this build"
      >
        <GitFork className="w-4 h-4" />
        <span className="hidden sm:inline">About this build</span>
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 backdrop-blur-sm p-4"
          onClick={handleBackdropClick}
          role="dialog"
          aria-modal="true"
          aria-label="About this build"
        >
          <div
            ref={modalRef}
            className="w-full max-w-md bg-gray-900 border border-gray-700 rounded-xl shadow-2xl overflow-hidden"
          >
            {/* Green accent bar */}
            <div className="h-1 bg-nvidia-green" />

            <div className="p-6 space-y-4">
              <div className="flex items-start justify-between gap-4">
                <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                  <GitFork className="w-4 h-4 text-nvidia-green" />
                  About this build
                </h3>
                <button
                  onClick={() => setOpen(false)}
                  className="text-gray-400 hover:text-white transition-colors"
                  aria-label="Close"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <p className="text-sm text-gray-300 leading-relaxed">
                This is a community fork of DC Lab Sim. All credit for the
                original simulator goes to its author — the maintained version
                lives at dclabsim.com.
              </p>

              <div className="bg-gray-800 border border-gray-700 rounded-lg p-3 space-y-2 text-sm text-gray-300">
                <div className="flex items-start gap-2">
                  <HardDrive className="w-4 h-4 mt-0.5 shrink-0 text-gray-400" />
                  <span>
                    <span className="text-white font-medium">
                      No sign-in in this build.
                    </span>{" "}
                    There is no backend, so accounts and cloud sync are
                    disabled. Your progress is saved in this browser only —
                    clearing site data erases it.
                  </span>
                </div>
                <div className="flex items-start gap-2">
                  <Bug className="w-4 h-4 mt-0.5 shrink-0 text-gray-400" />
                  <span>
                    Something broken here? Open an issue on{" "}
                    <a
                      href={FORK_ISSUES_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-nvidia-green hover:text-green-400 underline"
                    >
                      this fork&apos;s tracker
                    </a>
                    , not upstream — these changes only exist here.
                  </span>
                </div>
              </div>

              <div className="space-y-2 text-sm">
                <a
                  href={UPSTREAM_SITE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="upstream-site-link"
                  className={linkClass}
                >
                  <ExternalLink className="w-4 h-4" />
                  Original project — dclabsim.com
                </a>
                <a
                  href={UPSTREAM_REPO_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={linkClass}
                >
                  <ExternalLink className="w-4 h-4" />
                  Upstream repository
                </a>
                <a
                  href={FORK_REPO_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="fork-repo-link"
                  className={linkClass}
                >
                  <GitFork className="w-4 h-4" />
                  This fork&apos;s repository
                </a>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
