import {
  DEV_STYLES_ATTR,
  buildDevStylesUrl,
  rootRouteId,
} from '@tanstack/router-core'
import { transformManifestCssLink } from './transformAssetUrls'
import type { TransformAssetsFn } from './transformAssetUrls'
import type { ServerManifest, ServerManifestRoute } from '@tanstack/router-core'

// Pre-computed constant for dev styles URL basepath.
// Defaults to vite `base` (set via TSS_DEV_SSR_STYLES_BASEPATH in the plugin),
// aligning dev styles with how other CSS/JS assets are served.
const DEV_SSR_STYLES_BASEPATH = process.env.TSS_DEV_SSR_STYLES_BASEPATH || '/'
/**
 * @description Returns the router manifest data that should be sent to the client.
 * This includes only the assets and preloads for the current route and any
 * special assets that are needed for the client. It does not include relationships
 * between routes or any other data that is not needed for the client.
 */
export async function getStartManifest(): Promise<ServerManifest> {
  const { tsrStartManifest } = await import('tanstack-start-manifest:v')
  const startManifest = tsrStartManifest()
  const routes = startManifest.routes

  const manifestRoutes: Record<string, ServerManifestRoute> = {}

  for (const k in routes) {
    const v = routes[k]!
    const result = {} as ServerManifestRoute

    if (v.preloads && v.preloads.length > 0) {
      result.preloads = v.preloads
    }
    if (v.scripts && v.scripts.length > 0) {
      result.scripts = v.scripts
    }
    if (v.css?.length) {
      result.css = v.css
    }
    if (result.preloads || result.scripts || result.css) {
      manifestRoutes[k] = result
    }
  }

  const manifest = {
    ...(startManifest.scriptFormat
      ? { scriptFormat: startManifest.scriptFormat }
      : {}),
    ...(startManifest.inlineCss ? { inlineCss: startManifest.inlineCss } : {}),
    routes: manifestRoutes,
  }

  return manifest
}

export async function addDevStylesLink(
  manifest: ServerManifest,
  renderedRouteIds: Array<string>,
  transform?: TransformAssetsFn,
) {
  const { tsrStartManifest } = await import('tanstack-start-manifest:v')
  const { getRenderedRoutesToken } = tsrStartManifest()
  let href = buildDevStylesUrl(DEV_SSR_STYLES_BASEPATH, renderedRouteIds)
  if (getRenderedRoutesToken) {
    const token = await getRenderedRoutesToken(renderedRouteIds)
    href = href.split('?')[0] + '?rendered=' + token
  }
  const link = { href, [DEV_STYLES_ATTR]: true as const }
  const css = transform ? await transformManifestCssLink(link, transform) : link
  const rootRoute = manifest.routes[rootRouteId]
  manifest.routes[rootRouteId] = {
    ...rootRoute,
    css: [...(rootRoute?.css ?? []), css],
  }
}
