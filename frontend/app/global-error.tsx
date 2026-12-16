"use client";

import { RotateCcw, TriangleAlert } from "lucide-react";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "grid",
          placeItems: "center",
          background: "#07090e",
          color: "#e9eef8",
          fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif",
          padding: 24,
        }}
      >
        <main
          style={{
            maxWidth: 480,
            width: "100%",
            textAlign: "center",
            border: "1px solid #1d2431",
            borderRadius: 12,
            background: "#0b0e14",
            padding: "36px 24px",
          }}
        >
          <TriangleAlert size={22} color="#fb7185" aria-hidden />
          <h1 style={{ fontSize: 18, margin: "14px 0 8px" }}>The dashboard could not start this page</h1>
          <p style={{ fontSize: 12.5, lineHeight: 1.6, color: "#98a3b7", margin: 0 }}>
            An unexpected error interrupted the page. Nothing was sent to a model provider. Reload the page to
            try again.
          </p>
          {error.digest ? (
            <p style={{ fontFamily: "monospace", fontSize: 10, color: "#626d80", marginTop: 12 }}>
              REF {error.digest}
            </p>
          ) : null}
          <button
            type="button"
            onClick={reset}
            style={{
              marginTop: 20,
              display: "inline-flex",
              alignItems: "center",
              gap: 8,
              border: "1px solid rgba(94,234,212,0.4)",
              borderRadius: 8,
              background: "rgba(94,234,212,0.15)",
              color: "#5eead4",
              padding: "8px 12px",
              fontSize: 13,
              fontWeight: 500,
              cursor: "pointer",
            }}
          >
            <RotateCcw size={14} aria-hidden /> Try again
          </button>
        </main>
      </body>
    </html>
  );
}
