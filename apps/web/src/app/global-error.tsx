"use client";

import { ErrorScreen } from "@/components/ErrorScreen";
import "./globals.css";

/** Replaces the root layout when the layout itself fails. */
export default function GlobalError(props: { error: unknown; retry: () => void }) {
  return (
    <html lang="pt-BR">
      <body>
        <title>Algo deu errado</title>
        <ErrorScreen {...props} />
      </body>
    </html>
  );
}
