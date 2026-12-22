"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { Icon } from "@/components/ui/icons";
import { useToast } from "@/components/ui/toast";
import { clearOpenAIKey } from "@/lib/openai-key";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

/** Ends this browser's session and goes back to the home page. */
export function SignOutButton() {
  const router = useRouter();
  const toast = useToast();
  const [pending, setPending] = useState(false);

  return (
    <button
      type="button"
      className="btn btn--ghost"
      disabled={pending}
      onClick={async () => {
        setPending(true);
        // "local" ends this browser's session only, not the student's other devices.
        const { error } = await getSupabaseBrowserClient().auth.signOut({ scope: "local" });
        if (error) {
          setPending(false);
          toast("Couldn't sign out. Try again.", "error");
          return;
        }
        clearOpenAIKey();
        toast("Signed out");
        router.replace("/");
        router.refresh();
      }}
    >
      <Icon name="logout" /> {pending ? "Signing out…" : "Sign out"}
    </button>
  );
}
