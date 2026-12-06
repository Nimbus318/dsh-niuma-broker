import { realpathSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, transform } from 'esbuild'

const here = new URL('./', import.meta.url)

/**
 * Ordered stylesheet manifest bundled into the client CSS payload.
 * Order is cascade-significant: append new sheets or edit within domain sheets cleanly.
 */
export const CLIENT_CSS_FILES = Object.freeze([
  'client/styles/01-tokens-shell.css',
  'client/styles/02-resume-studio.css',
  'client/styles/03-drawers-jobs-base.css',
  'client/styles/04-jd-workbench-activity.css',
  'client/styles/05-handoff-boards-dialogs.css',
  'client/styles/06-copilot-pickers.css',
  'client/styles/07-markdown-graph-studio.css',
  'client/styles/08-insights-sheets-latest.css',
  'client/styles/09-sidebar-workbench.css',
])

export const CLIENT_EXTERNALS = Object.freeze([
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  '@deepseek-ai/dsh-client-ui-primitives',
])

/** Read and concatenate the ordered client stylesheet manifest. */
export async function readClientCss() {
  const parts = await Promise.all(
    CLIENT_CSS_FILES.map(relPath => readFile(new URL(relPath, here), 'utf8')),
  )
  return parts.join('\n')
}

function isCliEntry(metaUrl) {
  if (!process.argv[1]) return false
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(metaUrl))
  } catch {
    return false
  }
}

/**
 * Bundles `client/index.jsx` and minified ordered `client/styles/*.css` into the DSH client UMD/loader module.
 */
export async function buildClientBundle({
  outfile = fileURLToPath(new URL('dist/client.js', here)),
  write = true,
} = {}) {
  const { name } = JSON.parse(await readFile(new URL('package.json', here), 'utf8'))
  const rawCss = await readClientCss()
  const { code: css } = await transform(rawCss, { loader: 'css', minify: true, target: 'chrome120' })
  return build({
    entryPoints: [fileURLToPath(new URL('client/index.jsx', here))],
    outfile,
    bundle: true, format: 'cjs', platform: 'browser', target: 'chrome120',
    minify: true,
    write,
    loader: { '.svg': 'dataurl' },
    jsx: 'transform', jsxFactory: 'React.createElement', jsxFragment: 'React.Fragment',
    external: [...CLIENT_EXTERNALS],
    define: { __CAREER_AGENT_CSS__: JSON.stringify(css) },
    legalComments: 'linked',
    banner: {
      js: `/* ${name} — License: MIT. Third-party notices: THIRD_PARTY_NOTICES.md */\nwindow.__ModuleLoader__.load({id:${JSON.stringify(name)},factory(require){const module={exports:{}};const exports=module.exports;const __dshAsyncRequire=typeof require==='function'&&typeof require.async==='function'?require.async:null;`,
    },
    footer: { js: 'return module.exports}})' },
  })
}

/**
 * Bundles the on-demand ECharts Market Insights visualization chunk (`client/market-charts.jsx` -> `dist/client.market-charts.js`).
 */
export async function buildMarketChartsBundle({
  outfile = fileURLToPath(new URL('dist/client.market-charts.js', here)),
  write = true,
} = {}) {
  const { name } = JSON.parse(await readFile(new URL('package.json', here), 'utf8'))
  return build({
    entryPoints: [fileURLToPath(new URL('client/market-charts.jsx', here))],
    outfile,
    bundle: true, format: 'cjs', platform: 'browser', target: 'chrome120',
    minify: true,
    write,
    jsx: 'transform', jsxFactory: 'React.createElement', jsxFragment: 'React.Fragment',
    external: [...CLIENT_EXTERNALS],
    legalComments: 'linked',
    banner: {
      js: `/* ${name} (market-charts) — License: MIT. Third-party notices: THIRD_PARTY_NOTICES.md */\nwindow.__ModuleLoader__.load({id:${JSON.stringify(name)},chunk:"client.market-charts.js",factory(require){const module={exports:{}};const exports=module.exports;`,
    },
    footer: { js: 'return module.exports}})' },
  })
}

/**
 * Bundles the on-demand template gallery preview thumbnails (`client/template-gallery-previews.json` -> `dist/client.template-previews.js`).
 */
export async function buildTemplatePreviewsBundle({
  outfile = fileURLToPath(new URL('dist/client.template-previews.js', here)),
  write = true,
} = {}) {
  const { name } = JSON.parse(await readFile(new URL('package.json', here), 'utf8'))
  return build({
    stdin: {
      contents: "module.exports = require('./client/template-gallery-previews.json')",
      resolveDir: fileURLToPath(here),
      loader: 'js',
    },
    outfile,
    bundle: true, format: 'cjs', platform: 'browser', target: 'chrome120',
    minify: true,
    write,
    legalComments: 'linked',
    banner: {
      js: `/* ${name} (template-previews) — License: MIT. Third-party notices: THIRD_PARTY_NOTICES.md */\nwindow.__ModuleLoader__.load({id:${JSON.stringify(name)},chunk:"client.template-previews.js",factory(require){const module={exports:{}};const exports=module.exports;`,
    },
    footer: { js: 'return module.exports}})' },
  })
}

if (isCliEntry(import.meta.url)) {
  await buildMarketChartsBundle()
  await buildTemplatePreviewsBundle()
  await buildClientBundle()
}
