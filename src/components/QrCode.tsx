import { Maximize2, X } from "lucide-react";
import { useState, type ComponentProps } from "react";
import { createPortal } from "react-dom";
import type { QRCodeSVG } from "qrcode.react";
import { LazyBoundary, lazyWithPreload } from "./lazyComponent";
import { backdropCloseProps, useDialogFocus } from "./useDialogFocus";

type QrCodeProps = ComponentProps<typeof QRCodeSVG> & { size: number };

// The QR encoder is only needed for friend codes and invites, so it loads on demand.
const LazyQrCode = lazyWithPreload<QrCodeProps>(() =>
  import("qrcode.react").then((module) => module.QRCodeSVG)
);

export const preloadQrCode = LazyQrCode.preload;

/** QRCodeSVG with a blank square of the same size while the encoder loads. */
export function QrCode(props: QrCodeProps) {
  const placeholder = (
    <svg width={props.size} height={props.size} viewBox="0 0 1 1" aria-hidden="true" />
  );
  return (
    <LazyBoundary fallback={placeholder}>
      <LazyQrCode {...props} />
    </LazyBoundary>
  );
}

type ExpandableQrCodeProps = {
  value: string;
  size: number;
  /** Accessible label for the inline QR button (e.g. "Guest invitation QR code"). */
  label: string;
  /** Heading shown inside the fullscreen modal (e.g. "Player invite"). */
  title: string;
  /** Optional subtitle shown below the title in fullscreen (e.g. room name or hint). */
  subtitle?: string;
  level?: QrCodeProps["level"];
  marginSize?: number;
  className?: string;
  /** Hide the subtle "Fullscreen" caption under compact QR codes (still clickable). */
  compact?: boolean;
};

/**
 * A scannable QR code that expands to a high-contrast fullscreen modal when
 * tapped or clicked, making it easy to scan from a phone screen across a table.
 */
export function ExpandableQrCode({
  value,
  size,
  label,
  title,
  subtitle,
  level = "M",
  marginSize = 2,
  className = "",
  compact = false
}: ExpandableQrCodeProps) {
  const [fullscreen, setFullscreen] = useState(false);
  const dialogRef = useDialogFocus<HTMLElement>(fullscreen, () => setFullscreen(false));

  return (
    <>
      <button
        type="button"
        className={`share-qr share-qr-button ${compact ? "is-compact" : ""} ${className}`.trim()}
        aria-label={label}
        title="Click or tap for fullscreen QR code"
        onClick={() => setFullscreen(true)}
      >
        <QrCode value={value} size={size} level={level} marginSize={marginSize} />
        {!compact ? (
          <span className="share-qr-expand-hint" aria-hidden="true">
            <Maximize2 size={13} /> Tap for fullscreen
          </span>
        ) : null}
      </button>
      {fullscreen && typeof document !== "undefined"
        ? createPortal(
            <div
              className="qr-fullscreen-backdrop"
              role="presentation"
              {...backdropCloseProps(() => setFullscreen(false))}
            >
              <section
                ref={dialogRef}
                tabIndex={-1}
                className="qr-fullscreen-dialog"
                role="dialog"
                aria-modal="true"
                aria-label={`${title} fullscreen QR code`}
              >
                <div className="qr-fullscreen-header">
                  <div>
                    <h2>{title}</h2>
                    {subtitle ? <p className="muted">{subtitle}</p> : null}
                  </div>
                  <button
                    className="icon-button qr-fullscreen-close"
                    type="button"
                    aria-label="Close fullscreen QR code"
                    onClick={() => setFullscreen(false)}
                  >
                    <X size={20} />
                  </button>
                </div>
                <div className="qr-fullscreen-card">
                  <QrCode value={value} size={420} level={level} marginSize={3} />
                </div>
                <p className="qr-fullscreen-caption">Point a phone camera at this code to scan.</p>
                <button
                  className="text-button qr-fullscreen-done"
                  type="button"
                  onClick={() => setFullscreen(false)}
                >
                  Close
                </button>
              </section>
            </div>,
            document.body
          )
        : null}
    </>
  );
}
