import { createRoot } from 'react-dom/client'
import './styles.css'
import { App } from './App'
import { UiProvider } from './ui'

createRoot(document.getElementById('root')!).render(<UiProvider><App /></UiProvider>)
