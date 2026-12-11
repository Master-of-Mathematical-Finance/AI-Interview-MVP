import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Superday",
  description: "Quant interview practice for UofT Master of Mathematical Finance students.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
