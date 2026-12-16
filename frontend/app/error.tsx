"use client";

import { RotateCcw, TriangleAlert } from "lucide-react";

import { Button } from "@/components/ui";

export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="panel mx-auto max-w-xl px-6 py-10 text-center">
      <span className="mx-auto grid h-11 w-11 place-items-center rounded-xl border border-danger/25 bg-danger/10 text-danger">
        <TriangleAlert className="h-5 w-5" />
      </span>
      <h1 className="mt-4 text-[18px] font-semibold tracking-[-0.02em] text-fg">
        Something went wrong on this page
      </h1>
      <p className="mx-auto mt-2 max-w-md text-[12.5px] leading-relaxed text-muted">
        The page hit an unexpected error. Nothing was saved or sent to a provider. Try the page again, or open
        the Overview to check the gateway state.
      </p>
      {error.digest ? (
        <p className="mt-3 font-mono text-[10px] text-faint">REF {error.digest}</p>
      ) : null}
      <div className="mt-5 flex justify-center">
        <Button variant="primary" onClick={reset}>
          <RotateCcw className="h-3.5 w-3.5" /> Try again
        </Button>
      </div>
    </div>
  );
}
