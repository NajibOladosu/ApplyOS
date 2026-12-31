import { readFileSync } from 'node:fs'

/** The compiled file sits in dist/, one level below package.json, just like src/. */
export const VERSION: string = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version
