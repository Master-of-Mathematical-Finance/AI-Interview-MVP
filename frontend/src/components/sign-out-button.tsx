"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { getSupabaseBrowserClient } from "@/lib/supabase/client";

export function SignOutButton() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  return (
    <>
      <button
        type="button"
        className="button button--on-ink"
        disabled={pending}
        onClick={async () => {
          setPending(true);
          setFailed(false);
          // "local" ends this browser's session only, not the student's other devices.
          const { error } = await getSupabaseBrowserClient().auth.signOut({ scope: "local" });
          if (error) {
            setPending(false);
            setFailed(true);
            return;
          }
          router.replace("/sign-in");
          router.refresh();
        }}
      >
        {pending ? "Signing out…" : "Sign out"}
      </button>
      <span role="status" className="app-header__user">
        {failed ? "Couldn't sign out. Try again." : ""}
      </span>
    </>
  );
}
