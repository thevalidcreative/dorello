import { Component, StrictMode, Suspense, lazy, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Link, Route, Routes } from 'react-router-dom'
import './index.css'
import Home from './pages/Home'
import { desktop } from './platform/desktop'
import { Shell } from './ui/Shell'

const Studio = lazy(() => import('./pages/Studio'))
const Library = lazy(() => import('./pages/Library'))
const Queue = lazy(() => import('./pages/Queue'))
const Settings = lazy(() => import('./pages/Settings'))

class Boundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) { return { error } }
  render() {
    if (!this.state.error) return this.props.children
    return <main className="mx-auto max-w-md p-6 pt-24"><h1 className="mb-2 text-[20px] font-bold">Something went wrong</h1><p className="mb-2 text-dim">Your saved projects are not affected. Reload to continue.</p><p className="mb-5 font-mono text-[12px] text-bad">{this.state.error.message}</p><button type="button" className="h-8 rounded-[5px] bg-text px-3 font-medium text-bg hover:bg-white" onClick={() => location.reload()}>Reload</button></main>
  }
}
const NotFound = () => <Shell><h1 className="mt-16 mb-2 text-[26px] font-bold">There is no page here</h1><p className="text-dim">Go to the <Link to="/" className="text-text underline underline-offset-4">start page</Link> or your <Link to="/library" className="text-text underline underline-offset-4">library</Link>.</p></Shell>

if (desktop) void import('./platform/window').then((m) => m.setUpWindow())

createRoot(document.getElementById('root')!).render(
  <StrictMode><Boundary><BrowserRouter><Suspense fallback={null}><Routes>
    <Route path="/" element={<Home />} /><Route path="/studio/:id" element={<Studio />} /><Route path="/library" element={<Library />} />{desktop && <Route path="/queue" element={<Queue />} />}<Route path="/settings" element={<Settings />} /><Route path="*" element={<NotFound />} />
  </Routes></Suspense></BrowserRouter></Boundary></StrictMode>,
)
