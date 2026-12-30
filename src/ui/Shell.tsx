import type { ReactNode } from 'react'
import { Link, NavLink } from 'react-router-dom'
import { useJob } from '../state/job'
import { useStudio } from '../state/studio'
import { useQueue } from '../state/queue'
import { desktop } from '../platform/desktop'

export function Logo({ compact }: { compact?: boolean }) {
  return <Link to="/" className="flex shrink-0 items-center gap-2 font-bold" aria-label="Dorello home"><img src="/icon.svg" alt="" className="size-5" /><span className={compact ? 'max-xl:hidden' : ''}>Dorello</span></Link>
}
/** Frame for everything except the workspace. */
export function Shell({ children }: { children: ReactNode }) {
  const running = useJob((s) => s.running)
  const project = useStudio((s) => s.project)
  const waiting = useQueue((s) => s.items.filter((x) => x.state === 'waiting' || x.state === 'working').length)
  const link = ({ isActive }: { isActive: boolean }) => (isActive ? 'font-semibold' : 'text-dim hover:text-text')
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="mx-auto flex h-14 w-full max-w-[1120px] items-center gap-5 px-5">
        <Logo />
        <span className="flex-1" />
        {project && <Link to={`/studio/${project.id}`} className="max-w-52 truncate text-dim underline decoration-line underline-offset-4 hover:text-text max-sm:hidden">{running ? 'Analysing ' : 'Back to '}{project.name}</Link>}
        <nav className="flex gap-5">{desktop && <NavLink to="/queue" className={link}>Queue{waiting ? <span className="num ml-1.5 text-dim">{waiting}</span> : null}</NavLink>}<NavLink to="/library" className={link}>Library</NavLink><NavLink to="/settings" className={link}>Settings</NavLink></nav>
      </header>
      <main className="mx-auto w-full max-w-[1120px] flex-1 px-5 pb-16">{children}</main>
    </div>
  )
}
