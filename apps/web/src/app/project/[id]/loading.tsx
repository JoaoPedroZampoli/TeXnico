import { Spinner } from "@/components/ui";

export default function Loading() {
  return (
    <div className="flex h-dvh flex-col" role="status">
      <div className="h-12 border-b border-zinc-200 bg-white" />
      <div className="flex flex-1 items-center justify-center gap-2 text-sm text-zinc-500">
        <Spinner size={18} /> Abrindo projeto…
      </div>
    </div>
  );
}
