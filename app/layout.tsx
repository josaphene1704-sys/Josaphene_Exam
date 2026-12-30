import type { Metadata } from "next";
import { Heebo } from "next/font/google";
import { Suspense, type ReactNode } from "react";
import { ConvexAuthNextjsServerProvider } from "@/src/lib/convexAuth";
import "./globals.css";

// The app's font (ADR-36). next/font serves the files from this site: the browser never calls Google.
const heebo = Heebo({ subsets: ["hebrew", "latin"], variable: "--font-heebo", display: "swap" });

export const metadata: Metadata = {
  title: "מצפן AI",
  description: "הכנת הצעות נסיעה לסוכני מרכז השירות",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="he" dir="rtl" className={heebo.variable}>
      <body className="min-h-screen">
        {/* The provider reads the auth cookies, so it renders inside a Suspense boundary. */}
        <Suspense>
          <ConvexAuthNextjsServerProvider>{children}</ConvexAuthNextjsServerProvider>
        </Suspense>
      </body>
    </html>
  );
}
