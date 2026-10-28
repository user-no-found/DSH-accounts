/** Build portable Host modules and a lazy native FnDSH Client module. */
import { execFileSync } from 'node:child_process'
import { cpSync, readFileSync } from 'node:fs'
import { build } from 'esbuild'
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json'], { stdio: 'inherit' })
for (const extension of ['js', 'd.ts']) cpSync(new URL('index.' + extension, import.meta.resolve('@fndsh/time')), new URL('../lib/shared/time.' + extension, import.meta.url))
await build({
  entryPoints: ['src/client/plugin.tsx'], outfile: 'lib/client.js', bundle: true,
  platform: 'browser', format: 'cjs', target: 'es2022', jsx: 'automatic',
  external: ['react', 'react/jsx-runtime', '@deepseek-ai/*'], loader: { '.css': 'text', '.svg': 'dataurl', '.png': 'dataurl' },
  banner: { js: `window.__ModuleLoader__.load({id:${JSON.stringify(manifest.name)},factory:(require)=>{var module={exports:{}};var exports=module.exports;` },
  footer: { js: 'return module.exports;}});' },
})
