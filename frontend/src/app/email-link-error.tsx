"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { emailLinkError } from "@/lib/auth/routes";

// Fragments never reach the server proxy. Handle them only on the site URL.
export function EmailLinkError() {
  const router = useRouter();
  useEffect(() => {
    function checkFragment() {
      const target = emailLinkError(new URLSearchParams(window.location.hash.slice(1)));
      if (target) router.replace(target);
    }
    checkFragment();
    window.addEventListener("hashchange", checkFragment);
    return () => window.removeEventListener("hashchange", checkFragment);
  }, [router]);
  return null;
}
