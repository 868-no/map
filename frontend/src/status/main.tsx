// The status page's entry (D-240): the map's data layer and engine worker
// without the map. See StatusApp.
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import StatusApp from './StatusApp'
import '../base.css'
import './status.css'
import { setupPwa } from '../pwa'
import { defaultFilters, useStore } from '../state/store'

setupPwa()

// The store reads the map's link parameters from any address. Here only the
// period applies: a status is of every packet type, channel and broker, and
// `region` names this page's list, not the map's Regions panel.
useStore.setState({ filters: defaultFilters, selection: null, region: null })

const qc = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false } } })

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={qc}>
      <StatusApp />
    </QueryClientProvider>
  </StrictMode>,
)
