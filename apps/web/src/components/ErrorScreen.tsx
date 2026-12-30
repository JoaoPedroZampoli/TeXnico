"use client";

import { useEffect } from "react";
import { StatusScreen } from "./StatusScreen";
import { Button } from "./ui";

export function ErrorScreen({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => console.error(error), [error]);
  // Server errors reach the browser without details; the digest finds the original one in the server log.
  const digest = (error as { digest?: unknown } | null)?.digest;
  return (
    <StatusScreen
      title="Algo deu errado"
      text={
        <>
          Não foi possível carregar esta página. Tente de novo em alguns segundos.
          {typeof digest === "string" && <span className="mt-2 block text-xs text-zinc-500">Código do erro: {digest}</span>}
        </>
      }
    >
      <Button variant="primary" onClick={() => retry()}>
        Tentar de novo
      </Button>
      {/* A full page load also recovers from errors in the app shell. */}
      <Button onClick={() => (window.location.href = "/")}>Ir para o início</Button>
    </StatusScreen>
  );
}
