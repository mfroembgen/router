import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { VITE_ENVIRONMENT_NAMES } from '../../constants'
import type { Plugin, ViteDevServer } from 'vite'

export const renderedRoutesModule = 'virtual:tanstack-start-rendered-routes/'

export function usesExtendedFs(fs: { strict: boolean | 'extended' }) {
  return fs.strict === 'extended'
}

export function usesRenderedRouteTokens(server: ViteDevServer) {
  return (
    usesExtendedFs(server.config.server.fs) &&
    !server.config.experimental.bundledDev &&
    !server.environments[VITE_ENVIRONMENT_NAMES.client].config.isBundled &&
    !server.environments[VITE_ENVIRONMENT_NAMES.server].config.isBundled
  )
}

function parseRouteIds(json: string): Array<string> {
  const value: unknown = JSON.parse(json)
  if (!Array.isArray(value) || value.some((id) => typeof id !== 'string')) {
    throw new Error('Expected rendered route IDs')
  }
  return value
}

export function createRenderedRoutes() {
  const key = randomBytes(32)
  const sign = (payload: string) =>
    createHmac('sha256', key).update(payload).digest()
  const resolvedPrefix = '\0' + renderedRoutesModule
  const plugin: Plugin = {
    name: 'tanstack-start:rendered-routes',
    apply: 'serve',
    applyToEnvironment(environment) {
      return environment.name === VITE_ENVIRONMENT_NAMES.server
    },
    resolveId(id) {
      if (id.startsWith(renderedRoutesModule)) {
        return '\0' + id
      }
      return undefined
    },
    load(id) {
      if (!id.startsWith(resolvedPrefix)) {
        return undefined
      }
      const routes = parseRouteIds(
        decodeURIComponent(id.slice(resolvedPrefix.length)),
      )
      const payload = Buffer.from(JSON.stringify(routes)).toString('base64url')
      const signature = sign(payload).toString('base64url')
      return 'export default ' + JSON.stringify(payload + '.' + signature)
    },
  }

  function read(token: string | null): Array<string> | undefined {
    if (!token) {
      return undefined
    }
    const [payload, signature, extra] = token.split('.')
    if (
      !payload ||
      !signature ||
      extra !== undefined ||
      signature.length !== 43
    ) {
      return undefined
    }
    const supplied = Buffer.from(signature, 'base64url')
    const expected = sign(payload)
    if (
      supplied.length !== expected.length ||
      !timingSafeEqual(supplied, expected)
    ) {
      return undefined
    }
    return parseRouteIds(Buffer.from(payload, 'base64url').toString())
  }

  return { plugin, read }
}
