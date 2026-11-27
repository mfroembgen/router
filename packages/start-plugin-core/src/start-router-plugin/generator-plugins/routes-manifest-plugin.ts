import { rootRouteId } from '@tanstack/router-core'

import type { GeneratorPlugin } from '@tanstack/router-generator'

export type RoutesManifest = typeof globalThis.TSS_ROUTES_MANIFEST

/**
 * this plugin builds the routes manifest and stores it on globalThis
 * so that it can be accessed later (e.g. from a vite plugin)
 */
export function routesManifestPlugin(
  onRoutesManifest?: (routes: RoutesManifest) => void,
): GeneratorPlugin {
  return {
    name: 'routes-manifest-plugin',
    onRouteTreeChanged: ({ routeTree, rootRouteNode, routeNodes }) => {
      const allChildren = routeTree.map((d) => d.routePath)
      const routes: RoutesManifest = {
        [rootRouteId]: {
          filePath: rootRouteNode.fullPath,
          children: allChildren,
        },
        ...Object.fromEntries(
          routeNodes.map((d) => {
            const filePathId = d.routePath

            return [
              filePathId,
              {
                filePath: d.fullPath,
                children: d.children?.map((childRoute) => childRoute.routePath),
              },
            ]
          }),
        ),
      }

      globalThis.TSS_ROUTES_MANIFEST = routes
      onRoutesManifest?.(routes)
    },
  }
}
