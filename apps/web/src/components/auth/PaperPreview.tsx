/** Name tag of someone editing the document, like the cursors in the editor. */
function Caret({ name, color, blink }: { name: string; color: string; blink?: boolean }) {
  return (
    <span className="relative inline-block h-[1.1em] w-0 align-text-bottom">
      <span className={`absolute inset-y-0 left-0 w-[2px] ${blink ? "caret-blink" : ""}`} style={{ background: color }} />
      <span
        className="absolute bottom-full left-0 max-w-40 truncate rounded-[4px] rounded-bl-none px-1.5 py-0.5 font-sans text-[11px] leading-tight font-semibold whitespace-nowrap text-white"
        style={{ background: color }}
      >
        {name}
      </span>
    </span>
  );
}

const Cmd = ({ children }: { children: string }) => <span className="text-brand-500">{children}</span>;

/**
 * Decorative: the LaTeX source and the typeset page of the same document, on a cutting mat.
 * The name typed in the sign-up form becomes one of its authors as it is typed.
 */
export function PaperPreview({ headline, name = "" }: { headline: string; name?: string }) {
  const author = name.trim().slice(0, 40) || "Você";
  const firstName = author.split(/\s+/)[0];
  return (
    <div className="auth-mat relative flex h-full flex-col overflow-hidden rounded-3xl bg-brand-900 px-10 pt-14 xl:px-16">
      <p className="max-w-md font-display text-3xl leading-[1.15] tracking-tight text-balance text-white xl:text-4xl">{headline}</p>

      <div className="mt-10 w-fit max-w-full rounded-xl bg-zinc-950 px-5 py-4 font-mono text-[13px] leading-6 break-words text-zinc-100 shadow-xl">
        <div>
          <Cmd>\title</Cmd>
          {"{O efeito fotoelétrico}"}
        </div>
        <div>
          <Cmd>\author</Cmd>
          {"{Ana "}
          <Cmd>\and</Cmd>
          {" Bruno "}
          <Cmd>\and</Cmd> {author}
          {"}"}
        </div>
        <div>
          <Cmd>\maketitle</Cmd>
        </div>
      </div>

      {/* The sheet runs off the bottom edge on purpose. */}
      <div className="mt-8 ml-auto min-h-[34rem] w-full max-w-[34rem] flex-[1_0_auto] bg-white px-10 pt-14 font-paper text-[15px] leading-relaxed text-zinc-900 shadow-2xl xl:px-14">
        <div className="text-center text-[25px] leading-tight">O efeito fotoelétrico</div>
        <div className="mt-7 flex flex-wrap justify-center gap-x-8 gap-y-6 text-[17px]">
          <span>Ana</span>
          <span>Bruno</span>
          <span className="max-w-full break-words">
            {author}
            <Caret name={firstName} color="#047857" blink />
          </span>
        </div>
        <div className="mt-9 text-center text-[13px] font-bold">Resumo</div>
        <p className="mx-auto mt-1.5 max-w-[24rem] text-justify text-[13px] hyphens-auto">
          Medimos a energia dos elétrons emitidos por uma placa de zinco para diferentes frequências da luz e estimamos a
          constante de Planck.
        </p>
        <div className="mt-8 text-[19px] font-bold">
          <span className="mr-4">1</span>Introdução
        </div>
        <p className="mt-2.5">
          A energia cinética máxima de um elétron emitido é
          <Caret name="Ana" color="#7c3aed" />
        </p>
        <div className="my-4 flex items-center">
          <span className="flex-1 text-center">
            <i>K</i> = <i>hν</i> − <i>φ</i>
          </span>
          <span>(1)</span>
        </div>
        <p>
          em que <i>φ</i> é a função trabalho do metal.
          <Caret name="Bruno" color="#c2410c" />
        </p>
      </div>
    </div>
  );
}
