import { isRunnableDevEnvironment } from 'vite'
import { NodeRequest, sendNodeResponse } from 'srvx/node'
import { ENTRY_POINTS, VITE_ENVIRONMENT_NAMES } from '../../constants'
import { cleanId } from '../../start-compiler/utils'
import { ensureLatestClientBuild } from '../bundled-dev'
import {
  createRenderedRoutes,
  usesExtendedFs,
  usesRenderedRouteTokens,
} from './rendered-routes'
import {
  captureBundledDevStyles,
  collectBundledDevStyles,
  collectDevStyles,
  fetchCssFromModule,
} from './dev-styles'
import type { Connect, DevEnvironment, PluginOption, ViteDevServer } from 'vite'

function getSafeModuleRegistrar(
  environment: DevEnvironment,
): ((id: string) => void) | undefined {
  if (
    usesExtendedFs(environment.config.server.fs) &&
    'addSafeModule' in environment &&
    typeof environment.addSafeModule === 'function'
  ) {
    return environment.addSafeModule.bind(environment)
  }
  return undefined
}

async function collectUnbundledDevStyles(
  server: ViteDevServer,
  entries: Array<string>,
) {
  const serverEnv = server.environments[VITE_ENVIRONMENT_NAMES.server]
  const clientEnv = server.environments[VITE_ENVIRONMENT_NAMES.client]
  const registerStyles = usesRenderedRouteTokens(server)
  const addSafeServerModule = registerStyles
    ? getSafeModuleRegistrar(serverEnv)
    : undefined
  const addSafeClientModule = registerStyles
    ? getSafeModuleRegistrar(clientEnv)
    : undefined

  const css = await collectDevStyles({
    serverEnvironment: {
      moduleGraph: serverEnv.moduleGraph,
      async transformRequest(url) {
        if (addSafeServerModule) {
          const resolved = await serverEnv.pluginContainer.resolveId(url)
          if (resolved && !resolved.external) {
            addSafeServerModule(resolved.id)
          }
        }
        return serverEnv.transformRequest(url)
      },
    },
    rootDirectory: server.config.root,
    entries,
    loadCssContents: async (url, stylesheetFile) => {
      if (stylesheetFile && addSafeClientModule) {
        const resolved = await clientEnv.pluginContainer.resolveId(url)
        if (
          resolved &&
          !resolved.external &&
          cleanId(resolved.id) === stylesheetFile
        ) {
          addSafeClientModule(resolved.id)
        }
      }
      return fetchCssFromModule(clientEnv, url)
    },
  })
  return css ?? ''
}

export function devServerPlugin({
  getRouteFiles,
  devSsrStylesEnabled,
  installDevServerMiddleware,
}: {
  getRouteFiles: () => Promise<ReadonlyMap<string, string> | undefined>
  devSsrStylesEnabled: boolean
  installDevServerMiddleware: boolean | undefined
}): PluginOption {
  const renderedRoutes = createRenderedRoutes()
  let isTest = false
  let bundledDev = false
  let bundledStyles: ReturnType<typeof captureBundledDevStyles> | undefined

  return [
    renderedRoutes.plugin,
    {
      name: 'tanstack-start-core:dev-server',
      perEnvironmentStartEndDuringDev: true,
      perEnvironmentWatchChangeDuringDev: true,
      config(_userConfig, { mode }) {
        isTest = isTest ? isTest : mode === 'test'
      },
      configEnvironment(name, _config, { command }) {
        if (
          command === 'serve' &&
          devSsrStylesEnabled &&
          name === VITE_ENVIRONMENT_NAMES.client
        ) {
          // Bundled dev needs code-split CSS before a browser requests chunks.
          // Declare this even if a later config hook enables bundled dev.
          return {
            build: {
              rolldownOptions: {
                experimental: { devMode: { lazy: false } },
              },
            },
          }
        }
        return undefined
      },
      configResolved(config) {
        bundledDev =
          config.command === 'serve' && !!config.experimental.bundledDev
      },
      async buildStart() {
        if (
          this.environment.mode !== 'dev' ||
          this.environment.name !== VITE_ENVIRONMENT_NAMES.server
        ) {
          return
        }
        const addSafeModule = getSafeModuleRegistrar(this.environment)
        if (!addSafeModule) {
          return
        }
        const resolved = await this.resolve(ENTRY_POINTS.server, undefined, {
          isEntry: true,
        })
        if (resolved && !resolved.external) {
          addSafeModule(resolved.id)
        }
      },
      generateBundle() {
        if (
          bundledDev &&
          devSsrStylesEnabled &&
          this.environment.name === VITE_ENVIRONMENT_NAMES.client
        ) {
          bundledStyles = captureBundledDevStyles(
            this,
            this.environment.config.root,
          )
        }
      },
      watchChange: {
        order: 'post',
        sequential: true,
        handler(id) {
          if (
            bundledDev &&
            this.environment.name === VITE_ENVIRONMENT_NAMES.server &&
            this.environment.mode === 'dev'
          ) {
            // Vite skips server HMR hooks in bundled dev. Invalidate changed
            // transforms before notifying local or external SSR module runners.
            this.environment.moduleGraph.onFileChange(id)
            this.environment.hot.send({ type: 'full-reload', triggeredBy: id })
          }
        },
      },
      configureServer(viteDevServer) {
        if (isTest) {
          return
        }

        const clientEnv =
          viteDevServer.environments[VITE_ENVIRONMENT_NAMES.client]

        async function collectRouteStyles(entries: Array<string>) {
          if (entries.length === 0) {
            return ''
          }
          if (!bundledDev) {
            return collectUnbundledDevStyles(viteDevServer, entries)
          }

          // Wait for the bundled client's completed graph without
          // starting Vite's separate normal client container.
          await ensureLatestClientBuild(clientEnv)
          return collectBundledDevStyles(bundledStyles, entries) ?? ''
        }

        // CSS middleware registered in PRE-PHASE (before Vite's internal middlewares)
        // This ensures it handles /@tanstack-start/styles.css before any catch-all middleware
        // from other plugins (like nitro) that may be registered in the post-phase.
        // This makes the CSS endpoint work regardless of plugin order in the Vite config.
        // We check pathname.endsWith() to handle basepaths (e.g., /my-app/@tanstack-start/styles.css)
        // since pre-phase runs before Vite's base middleware strips the basepath.
        if (devSsrStylesEnabled) {
          const useTokens = usesRenderedRouteTokens(viteDevServer)
          viteDevServer.middlewares.use(async (req, res, next) => {
            const url = req.url ?? ''
            const pathname = url.split('?')[0]
            if (!pathname?.endsWith('/@tanstack-start/styles.css')) {
              return next()
            }

            try {
              // Parse route IDs from query param
              const urlObj = new URL(url, 'http://localhost')
              const ids = useTokens
                ? renderedRoutes.read(urlObj.searchParams.get('rendered'))
                : (urlObj.searchParams.get('routes') ?? '').split(',')
              if (!ids) {
                res.statusCode = 404
                res.end()
                return
              }

              // Build entries list from route file paths
              const entries: Array<string> = []

              // Look up route file paths from manifest
              // Only routes registered in the manifest are used - this prevents path injection
              const routeFiles = await getRouteFiles()
              for (const id of ids) {
                const file = routeFiles?.get(id)
                if (file) {
                  entries.push(file)
                }
              }

              const css = await collectRouteStyles(entries)

              res.setHeader('Content-Type', 'text/css')
              res.setHeader('Cache-Control', 'no-store')
              res.end(css)
            } catch (e) {
              // Log error but still return valid CSS response to avoid MIME type issues
              console.error('[tanstack-start] Error collecting dev styles:', e)
              res.setHeader('Content-Type', 'text/css')
              res.setHeader('Cache-Control', 'no-store')
              res.end(
                `/* Error collecting styles: ${e instanceof Error ? e.message : String(e)} */`,
              )
            }
          })
        }

        if (viteDevServer.config.experimental.bundledDev) {
          // Vite's bundled dev client watches sources separately, but Start still
          // needs the SSR environment's module graph to see route/server edits.
          viteDevServer.watcher.add(viteDevServer.config.root)
        }

        return () => {
          const serverEnv = viteDevServer.environments[
            VITE_ENVIRONMENT_NAMES.server
          ] as DevEnvironment | undefined

          if (!serverEnv) {
            throw new Error(
              `Server environment ${VITE_ENVIRONMENT_NAMES.server} not found`,
            )
          }

          const installMiddleware = installDevServerMiddleware
          if (installMiddleware === false) {
            return
          }
          if (installMiddleware == undefined) {
            // do not install middleware in middlewareMode by default
            if (viteDevServer.config.server.middlewareMode) {
              return
            }

            // do not install middleware if SSR env in case another plugin already did
            if (
              !isRunnableDevEnvironment(serverEnv) ||
              // do not check via `isFetchableDevEnvironment` since nitro does implement the `FetchableDevEnvironment` interface but not via inheritance (which this helper checks)
              'dispatchFetch' in serverEnv
            ) {
              return
            }
          }

          if (!isRunnableDevEnvironment(serverEnv)) {
            throw new Error(
              'cannot install vite dev server middleware for TanStack Start since the SSR environment is not a RunnableDevEnvironment',
            )
          }
          viteDevServer.middlewares.use(async (req, res) => {
            // fix the request URL to match the original URL
            // otherwise, the request URL will '/index.html'
            if (req.originalUrl) {
              req.url = req.originalUrl
            }
            const webReq = new NodeRequest({ req, res })

            try {
              const serverRunner = serverEnv.runner

              // Import and resolve the request by running the server request entry point
              // this request entry point must implement the `fetch` API as follows:
              /**
               * export default {
               *  fetch(req: Request): Promise<Response>
               * }
               */
              if (viteDevServer.config.experimental.bundledDev) {
                await ensureLatestClientBuild(clientEnv)
              }

              const serverEntry = await serverRunner.import(ENTRY_POINTS.server)
              const webRes = await serverEntry['default'].fetch(webReq)

              return sendNodeResponse(res, webRes)
            } catch (e) {
              console.error(e)
              try {
                viteDevServer.ssrFixStacktrace(e as Error)
              } catch {}

              if (
                webReq.headers.get('content-type')?.includes('application/json')
              ) {
                return sendNodeResponse(
                  res,
                  new Response(
                    JSON.stringify(
                      {
                        status: 500,
                        error: 'Internal Server Error',
                        message:
                          'An unexpected error occurred. Please try again later.',
                        timestamp: new Date().toISOString(),
                      },
                      null,
                      2,
                    ),
                    {
                      status: 500,
                      headers: {
                        'Content-Type': 'application/json',
                      },
                    },
                  ),
                )
              }

              return sendNodeResponse(
                res,
                new Response(
                  `
              <!DOCTYPE html>
              <html lang="en">
                <head>
                  <meta charset="UTF-8" />
                  <title>Error</title>
                  <script type="module">
                    import { ErrorOverlay } from '/@vite/client'
                    document.body.appendChild(new ErrorOverlay(${JSON.stringify(
                      prepareError(req, e),
                    ).replace(/</g, '\\u003c')}))
                  </script>
                </head>
                <body>
                </body>
              </html>
            `,
                  {
                    status: 500,
                    headers: {
                      'Content-Type': 'text/html',
                    },
                  },
                ),
              )
            }
          })
        }
      },
    },
  ]
}

/**
 * Formats error for SSR message in error overlay
 * @param req
 * @param error
 * @returns
 */
function prepareError(req: Connect.IncomingMessage, error: unknown) {
  const e = error as Error
  return {
    message: `An error occurred while server rendering ${req.url}:\n\n\t${
      typeof e === 'string' ? e : e.message
    } `,
    stack: typeof e === 'string' ? '' : e.stack,
  }
}
