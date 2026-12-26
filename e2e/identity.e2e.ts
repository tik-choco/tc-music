import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { expect, test } from '@playwright/test'
import type { Browser, BrowserContext, Page } from '@playwright/test'
import { isolatedArgs, LocalRelays } from '@tik-choco/mistseed/testing'

const APP = 'http://127.0.0.1:4173'
const POINTER_KEY = 'tc-shared-did-identity-cid-v1'
const POINTER = 'kv:tc-shared-did-identity-v1'

test.use({ locale: 'ja-JP', launchOptions: { args: isolatedArgs(APP) } })

test.describe.configure({ mode: 'parallel' })

interface Tools {
  ensureNode(): Promise<unknown>
  acquireRoom(room: string): unknown
  createDidIdentity(): Promise<{ did: string }>
  storage_add(name: string, bytes: Uint8Array): Promise<string>
  storage_get(cid: string): Promise<Uint8Array | undefined>
  setLogLevel(level: string): Promise<boolean>
}
type ToolWindow = Window & { tools: Tools }

const TOOLS = `<!doctype html><script type="importmap">${JSON.stringify({ imports: {
  '@tik-choco/mistlib': '/lib/mistlib/mistlib_wasm.js',
  '@tik-choco/mistlib-web': '/lib/mistlib-web/index.js',
} })}</script><script type="module">
import * as lib from '@tik-choco/mistlib-web'
import * as node from '/lib/mistseed/dist/node.js'
import * as identity from '/lib/mistseed/dist/identity/index.js'
node.configureNode({ app: 'e2e' })
window.tools = { ...lib, ...node, ...identity }
</script>`
const TYPES: Record<string, string> = { '.js': 'text/javascript', '.wasm': 'application/wasm' }

/** A browser of its own, with a page on the app's origin that can call mistlib directly. */
async function openTools(browser: Browser, relays: LocalRelays): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ serviceWorkers: 'block' })
  await relays.isolate(context, APP)
  await context.route(`${APP}/tools.html`, route => route.fulfill({ contentType: 'text/html', body: TOOLS }))
  await context.route(`${APP}/lib/**`, async route => {
    const path = new URL(route.request().url()).pathname.slice('/lib/'.length)
    const file = new URL(`../node_modules/@tik-choco/${path}`, import.meta.url)
    await route.fulfill({ contentType: TYPES[extname(path)] ?? 'text/plain', body: await readFile(file) })
  })
  const page = await context.newPage()
  await page.goto('/tools.html')
  await page.waitForFunction(() => 'tools' in window)
  return { context, page }
}

/** Stores a new identity the way earlier versions did. The key itself never leaves the page. */
function storeOldRecord(page: Page) {
  return page.evaluate(async key => {
    const { tools } = window as unknown as ToolWindow
    await tools.ensureNode()
    const identity = await tools.createDidIdentity()
    const json = JSON.stringify(identity)
    const cid = await tools.storage_add('tc-shared', new TextEncoder().encode(json))
    localStorage.setItem(key, cid)
    localStorage.setItem('tc-music-did-identity-v1', json)
    return { cid, did: identity.did }
  }, POINTER_KEY)
}

const pointer = (page: Page) => page.evaluate(key => localStorage.getItem(key), POINTER_KEY)

async function expectDid(page: Page, did: string) {
  await page.getByTestId('settings').click()
  await expect(page.locator('.identity-row code')).toHaveText(`${did.slice(0, 19)}…${did.slice(-8)}`)
}

for (const blocks of ['present', 'missing'] as const) {
  test(`a peer cannot get the shared identity record of an earlier version (blocks ${blocks})`, async ({ browser }) => {
    test.setTimeout(120_000)
    const relays = new LocalRelays()
    const room = `identity-${crypto.randomUUID()}`
    const { context, page: owner } = await openTools(browser, relays)
    const { context: peerContext, page: peer } = await openTools(browser, relays)
    const requests: string[] = []
    peer.on('console', message => {
      if (/Storage: (QUERY|WANT) received/.test(message.text())) requests.push(message.text())
    })

    const { cid, did } = await storeOldRecord(owner)
    if (blocks === 'missing') {
      await owner.evaluate(async () => (await navigator.storage.getDirectory()).removeEntry('mistlib-blocks', { recursive: true }))
    }
    await owner.evaluate(room => localStorage.setItem('tc-shared-llm-config-v1', JSON.stringify({
      v: 1, providers: [{ id: 'room', label: 'Room', baseUrl: `mist-network://${room}`, apiKey: '', models: [] }],
      presets: [], network: { roomId: '' }, updatedAt: new Date().toISOString(),
    })), room)
    // Requests appear in the log only when the level is set before the node starts.
    expect(await peer.evaluate(async room => {
      const { tools } = window as unknown as ToolWindow
      const watching = await tools.setLogLevel('debug')
      await tools.ensureNode()
      tools.acquireRoom(room)
      return watching
    }, room)).toBe(true)
    const connected = () => expect.poll(() => owner.evaluate(() =>
      (window as unknown as { __roomLinks: RTCPeerConnection[] }).__roomLinks.some(link => link.connectionState === 'connected')),
    { timeout: 40_000 }).toBe(true)

    await owner.goto('/')
    await expectDid(owner, did)
    await connected()
    if (blocks === 'present') expect(await pointer(owner)).toBe(POINTER)

    // An older app puts its CID back.
    await owner.evaluate(([key, cid]) => localStorage.setItem(key!, cid!), [POINTER_KEY, cid])
    await owner.reload()
    await expectDid(owner, did)
    await connected()
    await owner.waitForTimeout(3_000)
    expect(requests).toEqual([])

    const received = await peer.evaluate(async cid => {
      const { tools } = window as unknown as ToolWindow
      const timeout = new Promise<undefined>(resolve => setTimeout(resolve, 15_000))
      return Boolean(await Promise.race([tools.storage_get(cid).catch(() => undefined), timeout]))
    }, cid)
    expect(received).toBe(false)
    await context.close()
    await peerContext.close()
  })
}
