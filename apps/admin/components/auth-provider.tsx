"use client";

import { SessionProvider } from "next-auth/react";
import { useEffect } from "react";
import { installAdminCsrfFetchInterceptor } from "@/lib/csrf-client";

if (typeof window !== "undefined") {
  installAdminCsrfFetchInterceptor();
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    installAdminCsrfFetchInterceptor();
  }, []);

  return <SessionProvider>{children}</SessionProvider>;
}
