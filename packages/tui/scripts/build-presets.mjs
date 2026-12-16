import { copyFile, readFile, writeFile } from 'node:fs/promises'
import { parseEntryYaml, stringifyEntryYaml } from '@deepseek-ai/cordis-plugin-include'

async function readPatch(url) {
  return parseEntryYaml(await readFile(url, 'utf8'))
}

// TUI 直接叠加在 dsh-base 上。保留官方预设和对公共服务的配置，跳过 SDK 应用专属行。
const base = await readPatch(new URL(import.meta.resolve('@deepseek-ai/dsh-base/cordis.patch.yml')))
const baseIds = new Set(base.flatMap(patch => patch.insert.map(row => row.id)))
const manifest = new URL(import.meta.resolve('@deepseek-ai/dsh-sdk-preset/package.json'))
const { dsh } = JSON.parse(await readFile(manifest, 'utf8'))
const layers = await Promise.all(dsh.bundle.patch.map(file => readPatch(new URL(file, manifest))))
const patches = layers.flat().filter(patch => patch.insert || baseIds.has(patch.id))

await writeFile(new URL('../lib/presets.patch.yml', import.meta.url), stringifyEntryYaml(patches, { lineWidth: -1 }))
await copyFile(new URL('LICENSE', manifest), new URL('../lib/presets.LICENSE', import.meta.url))
