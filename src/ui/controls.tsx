import clsx from 'clsx'
import type { ButtonHTMLAttributes, ReactNode } from 'react'

export function Button({ variant = 'default', className, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'default' | 'primary' | 'quiet' | 'danger' }) {
  return <button type="button" {...p} className={clsx('inline-flex h-8 items-center justify-center gap-1.5 rounded-[5px] px-3 font-medium whitespace-nowrap transition-colors disabled:opacity-45',
    variant === 'default' && 'border border-line bg-raised enabled:hover:border-[#4a5056]',
    variant === 'primary' && 'bg-text text-bg enabled:hover:bg-white',
    variant === 'quiet' && 'text-dim enabled:hover:bg-raised enabled:hover:text-text',
    variant === 'danger' && 'border border-bad/50 text-bad enabled:hover:bg-bad/10', className)} />
}
export function IconButton({ label, active, className, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; active?: boolean }) {
  return <button type="button" aria-label={label} title={label} aria-pressed={active} {...p}
    className={clsx('inline-flex size-8 shrink-0 items-center justify-center rounded-[5px] transition-colors disabled:opacity-35', active ? 'bg-text text-bg' : 'text-dim enabled:hover:bg-raised enabled:hover:text-text', className)} />
}
export function Segmented<T extends string | number>({ label, value, options, onChange, className }: { label: string; value: T; options: { value: T; label: ReactNode; title?: string }[]; onChange: (v: T) => void; className?: string }) {
  return (
    <div role="radiogroup" aria-label={label} className={clsx('inline-flex h-8 rounded-[5px] border border-line bg-bg p-0.5', className)}>
      {options.map((o) => (
        <button key={String(o.value)} type="button" role="radio" aria-checked={o.value === value} title={o.title} onClick={() => onChange(o.value)}
          className={clsx('tight flex-1 rounded-[3px] px-2.5 whitespace-nowrap transition-colors', o.value === value ? 'bg-raised font-semibold text-text' : 'text-dim hover:text-text')}>{o.label}</button>
      ))}
    </div>
  )
}
export function Select<T extends string>({ label, value, options, onChange, className }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; className?: string }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value as T)} className={clsx('h-8 min-w-0 rounded-[5px] border border-line bg-raised pr-7 pl-2 hover:border-[#4a5056]', className)}>
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  )
}
export function Check({ label, checked, onChange }: { label: ReactNode; checked: boolean; onChange: (v: boolean) => void }) {
  return <label className="flex cursor-pointer items-start gap-2"><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-[3px] accent-[#eceae4]" /><span>{label}</span></label>
}
export function Bar({ value, color, label }: { value: number; color?: string; label?: string }) {
  return <div role="progressbar" aria-label={label} aria-valuenow={Math.round(value * 100)} aria-valuemin={0} aria-valuemax={100} className="h-[3px] overflow-hidden rounded-full bg-line"><div className="h-full rounded-full" style={{ width: `${Math.max(0, Math.min(1, value)) * 100}%`, background: color ?? '#eceae4' }} /></div>
}
export function Panel({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return <section className="border-b border-line px-4 py-4"><div className="mb-2.5 flex items-center justify-between gap-2"><h3 className="font-semibold">{title}</h3>{aside}</div>{children}</section>
}
export function Row({ k, children }: { k: string; children: ReactNode }) {
  return <div className="flex min-h-6 items-center justify-between gap-3"><dt className="text-dim">{k}</dt><dd className="num text-right font-medium">{children}</dd></div>
}
export function Notice({ tone = 'warn', children }: { tone?: 'warn' | 'bad' | 'info'; children: ReactNode }) {
  return <p role={tone === 'bad' ? 'alert' : undefined} className={clsx('rounded-[5px] border px-3 py-2', tone === 'warn' && 'border-warn/40 text-warn', tone === 'bad' && 'border-bad/50 text-bad', tone === 'info' && 'border-line text-dim')}>{children}</p>
}
