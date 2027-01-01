// Only for the explicitly requested live-model part of demo:journey.
// No remote shop, even if the agent were to request a build.
const send = globalThis.fetch
globalThis.fetch = async (input, init) => {
  const origin = new URL(input instanceof Request ? input.url : input).origin
  if (!origin.startsWith('http://127.0.0.1:') && origin !== 'https://api.openai.com')
    throw new Error('Not a demo endpoint.')
  return send(input, { ...init, redirect: 'error' })
}
