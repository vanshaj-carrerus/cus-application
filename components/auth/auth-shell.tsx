import { Logo } from "@/components/layout/logo";

/** Sign-in, forgot password and invite pages: the form on the left, the brand panel beside it on wide screens. */
export function AuthShell({ title, description, children }: { title: string; description?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="grid min-h-screen w-full lg:grid-cols-[minmax(28rem,1fr)_1.15fr]">
      <div className="flex flex-col px-6 py-6 sm:px-10">
        <Logo />
        <main className="stagger mx-auto flex w-full max-w-sm flex-1 flex-col justify-center py-10">
          <div className="mb-6">
            <h1 className="text-3xl font-semibold text-slate-900">{title}</h1>
            {description && <p className="mt-2 text-pretty text-sm text-slate-500">{description}</p>}
          </div>
          <div>{children}</div>
        </main>
      </div>
      <BrandPanel />
    </div>
  );
}

const RINGS = [
  { r: 62, share: 0.34, delay: 0 },
  { r: 104, share: 0.58, delay: 120 },
  { r: 146, share: 0.46, delay: 240 },
  { r: 188, share: 0.72, delay: 360 },
];

/** The logo's open ring, repeated: each one draws itself towards the same warm dot. */
function BrandPanel() {
  return (
    <aside className="relative m-3 hidden overflow-hidden rounded-2xl bg-brand-900 lg:flex lg:flex-col lg:justify-end">
      <svg viewBox="0 0 480 480" className="absolute -right-24 -top-24 size-[min(46rem,85%)]" aria-hidden>
        {RINGS.map(({ r, share, delay }) => (
          <g key={r} fill="none" strokeWidth="14" strokeLinecap="round" transform="rotate(100 240 240)">
            <circle cx="240" cy="240" r={r} className="stroke-white/5" />
            <circle cx="240" cy="240" r={r} pathLength={100} strokeDasharray="100 100" strokeDashoffset={100 - share * 100} className="stroke-brand-400/70" style={{ animation: `ring 1400ms var(--ease-out) ${delay}ms backwards` }} />
          </g>
        ))}
        <circle cx="240" cy="240" r="20" className="fill-spark-400" />
      </svg>
      <div className="relative max-w-lg p-12">
        <p className="font-display text-4xl font-semibold leading-tight tracking-tight text-white">The right job, already applied for.</p>
        <p className="mt-4 max-w-md text-pretty text-brand-100">Match candidates to live jobs, tailor every resume and cover letter, and follow each application through to an offer.</p>
      </div>
    </aside>
  );
}
