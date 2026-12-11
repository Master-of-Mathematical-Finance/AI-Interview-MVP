import { Fraunces, Geist, Geist_Mono } from "next/font/google";

/** Display serif for headlines and hero scores. */
export const displayFont = Fraunces({
  subsets: ["latin"],
  axes: ["opsz", "SOFT"],
  variable: "--font-display",
  display: "swap",
});

/** Workhorse UI sans. */
export const uiFont = Geist({
  subsets: ["latin"],
  variable: "--font-ui",
  display: "swap",
});

/** Tabular figures for scores, counts and codes. */
export const monoFont = Geist_Mono({
  subsets: ["latin"],
  variable: "--font-mono",
  display: "swap",
});

export const fontVariables = [displayFont.variable, uiFont.variable, monoFont.variable].join(" ");
