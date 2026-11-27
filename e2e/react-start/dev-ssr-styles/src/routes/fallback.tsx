import { createFileRoute } from '@tanstack/react-router'
import '../styles/fallback.css'

export const Route = createFileRoute('/fallback')({
  server: {
    handlers: {
      POST: () => new Response('ok'),
    },
  },
})
