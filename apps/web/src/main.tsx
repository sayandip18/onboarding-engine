import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import FakeApp from './family/FakeApp.tsx'
import ParentForm from './family/ParentForm.tsx'
import { LinkExpired } from './family/Shell.tsx'

const { pathname } = window.location

/** Public pages live at their own paths; everything else is the admin panel. */
const page = pathname.startsWith('/f/') ? <ParentForm token={pathname.slice(3)} />
  : pathname === '/app' ? <FakeApp />
  : pathname === '/link-expired' ? <LinkExpired />
  : <App />

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {page}
  </StrictMode>,
)
