import type { Metadata, Viewport } from "next";

import { Shell } from "@/components/shell";

import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "ModelGate — AI gateway dashboard",
    template: "%s · ModelGate",
  },
  description:
    "A clear dashboard for managing AI requests: teams, protected API keys, request limits, budgets, records, usage charts and traced Gemini calls.",
  applicationName: "ModelGate",
  keywords: ["AI gateway", "LiteLLM", "Gemini", "Redis", "teams"],
  robots: { index: true, follow: true },
};

export const viewport: Viewport = {
  themeColor: "#07090e",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html:
              "try{if(localStorage.getItem('modelgate.theme')==='light')document.documentElement.dataset.theme='light'}catch(e){}",
          }}
        />
      </head>
      <body>
        <Shell>{children}</Shell>
      </body>
    </html>
  );
}
