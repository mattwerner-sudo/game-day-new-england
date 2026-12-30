import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { NEWSLETTER_URL } from "@/lib/newsletter";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Game Day New England - New England College Sports Schedule",
  description:
    "Find college sports games and meets happening near you across New England - every varsity sport and every division, women's and non-revenue sports included, all six states.",
  openGraph: { siteName: "Game Day New England", type: "website" },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        {children}
        <footer className="mt-auto border-t border-zinc-200 bg-zinc-50 px-4 py-6 text-center text-xs text-zinc-500 dark:border-zinc-800 dark:bg-black">
          <p className="flex justify-center gap-4">
            <a
              href={NEWSLETTER_URL}
              className="font-medium text-orange-600 hover:underline dark:text-orange-400"
            >
              Get the weekly newsletter
            </a>
            <a href="/privacy" className="hover:underline">
              Privacy
            </a>
          </p>
          <p className="mx-auto mt-2 max-w-xl">
            Independent guide, not affiliated with or endorsed by any school or conference. Names and
            logos belong to their owners.
          </p>
        </footer>
      </body>
    </html>
  );
}
