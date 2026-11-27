import { createRouter } from '@tanstack/react-router'
import { routeTree } from './routeTree.gen'

export function getRouter() {
  const router = createRouter({
    routeTree,
    scrollRestoration: true,
    defaultPreload: false,
    defaultComponent: () => (
      <p data-testid="fallback-page" className="fallback-page">
        Rendered by the default component
      </p>
    ),
  })

  return router
}
