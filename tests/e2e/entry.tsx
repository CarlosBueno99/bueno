import { createRoot } from 'react-dom/client'
import { RouterProvider, createRouter } from '@tanstack/react-router'
import { ClerkProvider } from '@clerk/react'
import DataProvider from '../../src/providers/DataProvider'
import { routeTree } from '../../src/routeTree.gen'
const router = createRouter({ routeTree })
createRoot(document.getElementById('root')!).render(
  <ClerkProvider publishableKey="pk_test_test">
    <DataProvider>
      <RouterProvider router={router} />
    </DataProvider>
  </ClerkProvider>,
)
