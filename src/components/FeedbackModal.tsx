import { useRef } from "react";
import { X, MessageSquare, ExternalLink } from "lucide-react";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { FORK_ISSUES_URL } from "@/constants/buildConfig";

interface FeedbackModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function FeedbackModal({ isOpen, onClose }: FeedbackModalProps) {
  const modalRef = useRef<HTMLDivElement>(null);

  useFocusTrap(modalRef, { isActive: isOpen, onEscape: onClose });

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80"
      data-testid="feedback-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={modalRef}
        className="bg-gray-900 border border-gray-700 rounded-xl w-full max-w-md mx-4 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-700">
          <div className="flex items-center gap-2 text-nvidia-green font-semibold">
            <MessageSquare className="w-5 h-5" />
            Send Feedback
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded hover:bg-gray-700 text-gray-400 hover:text-white transition-colors"
            aria-label="Close feedback"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div
            className="bg-gray-800 border border-gray-600 rounded-lg p-3 text-sm text-gray-300"
            data-testid="feedback-fork-notice"
          >
            <p>
              This fork has no backend, so there is no in-app feedback form.
              Open an issue on this fork&apos;s tracker instead — upstream
              cannot fix what only exists here.
            </p>
          </div>

          <a
            href={FORK_ISSUES_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="w-full flex items-center justify-center gap-2 px-4 py-2 bg-nvidia-green text-black rounded-lg font-medium text-sm hover:bg-nvidia-darkgreen transition-colors"
          >
            <ExternalLink className="w-4 h-4" />
            Open an issue
          </a>
        </div>
      </div>
    </div>
  );
}
