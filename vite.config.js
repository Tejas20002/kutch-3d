import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

// Dev-only: lets the page save a rendered frame (POST /__shot?name=x, JPEG body)
// to SHOT_DIR for visual checks. Not included in production builds.
const shotSaver = {
  name: 'dev-shot-saver',
  apply: 'serve',
  configureServer(server) {
    const dir = process.env.SHOT_DIR
    if (!dir) return
    server.middlewares.use('/__shot', (req, res) => {
      const name = (new URL(req.url, 'http://x').searchParams.get('name') || 'shot').replace(/[^\w-]/g, '')
      const chunks = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => {
        mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, name + '.jpg'), Buffer.concat(chunks))
        res.end('ok')
      })
    })
  },
}

// SEO: the site's absolute address for share images and canonical links (social sites need
// full URLs). SITE_URL wins; on Vercel the production domain is used automatically.
const siteUrl = (
  process.env.SITE_URL ||
  (process.env.VERCEL_PROJECT_PRODUCTION_URL && 'https://' + process.env.VERCEL_PROJECT_PRODUCTION_URL) ||
  (process.env.VERCEL_URL && 'https://' + process.env.VERCEL_URL) ||
  ''
).replace(/\/$/, '')
const seo = {
  name: 'seo',
  transformIndexHtml: (html) => html.replaceAll('%SITE_URL%', siteUrl),
  generateBundle() {
    const robots = 'User-agent: *\nAllow: /\n' + (siteUrl ? `Sitemap: ${siteUrl}/sitemap.xml\n` : '')
    this.emitFile({ type: 'asset', fileName: 'robots.txt', source: robots })
    if (siteUrl)
      this.emitFile({
        type: 'asset',
        fileName: 'sitemap.xml',
        source: `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>${siteUrl}/</loc><lastmod>${new Date().toISOString().slice(0, 10)}</lastmod><changefreq>weekly</changefreq></url>\n</urlset>\n`,
      })
  },
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), shotSaver, seo],
})
