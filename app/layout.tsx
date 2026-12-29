import type { Metadata } from "next";
import { Suspense, type ReactNode } from "react";
import { ConvexAuthNextjsServerProvider } from "@/src/lib/convexAuth";
import "./globals.css";

export const metadata: Metadata = {
  title: "מצפן AI",
  description: "הכנת הצעות נסיעה לסוכני מרכז השירות",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="he" dir="rtl">
      <body className="min-h-screen">
        {/* The provider reads the auth cookies, so it renders inside a Suspense boundary. */}
        <Suspense>
          <ConvexAuthNextjsServerProvider>{children}</ConvexAuthNextjsServerProvider>
        </Suspense>
      </body>
    </html>
  );
}
