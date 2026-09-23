import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

// Runs api/reservations.js's handler in-process during `vite dev`, so local
// testing doesn't depend on `vercel dev` (whose emulated build can hang).
// Production still deploys api/ as real Vercel serverless functions —
// this plugin only registers middleware in the dev server, never in build.
function localApiPlugin() {
  return {
    name: 'local-api',
    configureServer(server) {
      server.middlewares.use('/api', async (req, res, next) => {
        const pathname = (req.url || '').split('?')[0]
        // e.g. "/reservations" or "/cron/expire-pending"; never "_lib", no dots/traversal.
        if (!/^\/[a-z0-9-]+(?:\/[a-z0-9-]+)?$/.test(pathname)) return next()
        const chunks = []
        for await (const chunk of req) chunks.push(chunk)
        const raw = Buffer.concat(chunks).toString('utf8')
        try {
          req.body = raw ? JSON.parse(raw) : {}
        } catch {
          req.body = {}
        }
        res.status = (code) => { res.statusCode = code; return res }
        res.json = (data) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(data)) }
        let handler
        try {
          ;({ default: handler } = await server.ssrLoadModule(`/api${pathname}.js`))
        } catch (err) {
          if (err?.code !== 'ERR_MODULE_NOT_FOUND' && !/Failed to load url|Cannot find/.test(String(err?.message))) console.error(err)
          res.status(404).json({ ok: false, error: 'not_found' })
          return
        }
        await handler(req, res)
      })
    },
  }
}

export default defineConfig(({ mode }) => {
  // api/reservations.js reads process.env directly (like it does on Vercel);
  // Vite only auto-exposes VITE_-prefixed vars to import.meta.env, so pull
  // the rest of .env into process.env ourselves for the dev middleware above.
  Object.assign(process.env, loadEnv(mode, process.cwd(), ''))
  return {
    plugins: [react(), localApiPlugin()],
    test: {
      environment: 'node',
    },
    build: {
      target: 'es2020',
      cssCodeSplit: true,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (!id.includes('node_modules')) return
            if (id.includes('framer-motion')) return 'motion'
            if (id.includes('lucide-react')) return 'icons'
            if (id.match(/[\\/]react(-dom)?[\\/]/) || id.includes('scheduler')) return 'react'
            return 'vendor'
          },
        },
      },
    },
  }
})
