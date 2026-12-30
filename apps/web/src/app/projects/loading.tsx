export default function Loading() {
  return (
    <div className="min-h-full" role="status" aria-label="Carregando projetos">
      <div className="h-14 border-b border-zinc-200 bg-white" />
      <div className="mx-auto max-w-6xl animate-pulse px-4 py-8 sm:px-6">
        <div className="h-7 w-44 rounded-lg bg-zinc-200" />
        <div className="mt-3 h-4 w-72 max-w-full rounded bg-zinc-200/70" />
        <div className="mt-14 divide-y divide-zinc-100 overflow-hidden rounded-2xl border border-zinc-200 bg-white">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="flex items-center gap-3 px-5 py-3.5">
              <div className="h-9 w-9 rounded-lg bg-zinc-100" />
              <div className="h-4 w-1/3 rounded bg-zinc-100" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
