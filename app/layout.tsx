import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "WindowCheck — move the clock, watch the headline change",
  description:
    "Test whether a Solana token return headline is robust or an artifact of its time window. Hourly CoinGecko onchain data, fixed duration, fail-closed.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
