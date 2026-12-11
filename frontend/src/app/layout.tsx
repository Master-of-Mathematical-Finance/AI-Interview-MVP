import type { Metadata, Viewport } from "next";

import { fontVariables } from "./fonts";
import "./globals.css";

export const metadata: Metadata = {
  title: "Superday",
  description: "Quant interview practice for UofT Master of Mathematical Finance students.",
};

export const viewport: Viewport = {
  themeColor: "#0f2c31",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={fontVariables}>
      <body>{children}</body>
    </html>
  );
}
