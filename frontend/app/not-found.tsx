import Link from "next/link";
import { ArrowLeft, Compass } from "lucide-react";

export default function NotFound() {
  return (
    <div className="panel mx-auto max-w-xl px-6 py-10 text-center">
      <span className="mx-auto grid h-11 w-11 place-items-center rounded-xl border border-line-strong/70 bg-elevated text-muted">
        <Compass className="h-5 w-5" />
      </span>
      <p className="mt-4 font-mono text-[10px] tracking-[0.16em] text-faint uppercase">404 · NOT FOUND</p>
      <h1 className="mt-2 text-[18px] font-semibold tracking-[-0.02em] text-fg">
        This page does not exist
      </h1>
      <p className="mx-auto mt-2 max-w-md text-[12.5px] leading-relaxed text-muted">
        The address may be misspelled, or the page may have moved. Use the navigation to open the Overview,
        Playground or request logs.
      </p>
      <div className="mt-5 flex justify-center">
        <Link
          href="/"
          className="btn btn-primary focus-ring"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> Back to Overview
        </Link>
      </div>
    </div>
  );
}
