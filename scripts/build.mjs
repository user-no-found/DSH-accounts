/** Build portable Host modules and a lazy native FnDSH Client module. */
import { execFileSync } from 'node:child_process'
import { cpSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { build } from 'esbuild'
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
// A clean output keeps renamed or deleted modules out of the published package.
rmSync(new URL('../lib', import.meta.url), { recursive: true, force: true })
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json'], { stdio: 'inherit' })
const time = createRequire(import.meta.url).resolve('@fndsh/time')
cpSync(time, new URL('../lib/shared/time.js', import.meta.url))
cpSync(time.replace(/\.js$/, '.d.ts'), new URL('../lib/shared/time.d.ts', import.meta.url))
await build({
  entryPoints: ['src/client/plugin.tsx'], outfile: 'lib/client.js', bundle: true,
  platform: 'browser', format: 'cjs', target: 'es2022', jsx: 'automatic',
  external: ['react', 'react/jsx-runtime', '@deepseek-ai/*'], loader: { '.css': 'text', '.svg': 'dataurl', '.png': 'dataurl' },
  banner: { js: `window.__ModuleLoader__.load({id:${JSON.stringify(manifest.name)},factory:(require)=>{var module={exports:{}};var exports=module.exports;` },
  footer: { js: 'return module.exports;}});' },
})
// Only lib/client.js is the browser entry; tsc's per-module client output is not loadable in the host.
rmSync(new URL('../lib/client', import.meta.url), { recursive: true, force: true })
