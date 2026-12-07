/**
 * The wiring between the plugin and the host's model service.
 *
 * These tests exist because of a defect that shipped and could not be seen from
 * a unit test of the consolidator: the consolidator was correct, the reader was
 * correct, and the *call* threw every answer away. `StreamChunk.finish.reason`
 * is a tagged object (`{ kind: 'stop' }`), and the code compared it to the
 * string `'stop'`. That comparison is always true, so a successful call looked
 * like a finished-with-error call and returned null — 64 real sessions failed
 * with "no answer from the model" while the model had answered every one.
 *
 * A test that only asserted "an answer is returned" would have passed against a
 * fake that emitted no finish chunk at all, which is exactly how it got through.
 * So each test here builds the stream chunk-by-chunk in the host's real shape.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { apply, defaultSessionsDir, DEFAULT_CONFIG } from '../lib/index.js'

/** A ctx good enough for apply(), with a model service we control. */
function makeCtx({ stream, providers, models } = {}) {
  const sections = []
  const tools = []
  const handlers = {}
  const llm = {
    stream: stream || (async function* empty() {}),
    listProviders: providers ? () => providers : undefined,
    listModels: models ? async (p) => models[p] || [] : undefined,
  }
  const ctx = {
    effect: (fn) => (typeof fn === 'function' ? fn() : undefined),
    get: (name) => (name === 'llm' ? llm : name === 'logger' ? null : undefined),
    systemPrompt: { section: (s) => { sections.push(s); return () => {} } },
    tools: { register: (t) => { tools.push(t); return () => {} } },
    on: (evt, fn) => { handlers[evt] = fn; return () => {} },
  }
  return { ctx, sections, tools, handlers, llm }
}

const tmpdir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-wire-'))

/**
 * A config with an explicit route.
 *
 * The stream-shape tests are about what the call does with chunks, so the route
 * is configured rather than discovered — otherwise a failure here would be
 * ambiguous between "the chunk handling is wrong" and "no route was available".
 */
const withRoute = (dir) => ({
  dataDir: dir,
  sessionsDir: tmpdir(),
  routes: false,
  provider: 'test-provider',
  model: 'test-model',
})

/** The chunk sequence a real adapter produces for a one-paragraph answer. */
function* answerStream(text, kind = 'stop') {
  yield { type: 'text-delta', text }
  yield { type: 'finish', reason: { kind } }
}

test('a successful stream is not mistaken for a failure', async () => {
  // The shipped bug: `reason !== 'stop'` where reason is `{ kind: 'stop' }`.
  const { ctx, sections } = makeCtx({
    stream: async function* () { yield* answerStream('{"ops":[]}') },
  })
  const out = apply(ctx, withRoute(tmpdir()))
  assert.ok(out.service.ask, 'the wiring installed a model call')

  const got = await out.service.ask({ prompt: 'x' })
  assert.equal(got, '{"ops":[]}', 'the text the model sent comes back')
  assert.ok(sections.length >= 0)
})

test('a max-tokens finish with no text is reported as such, not as an empty answer', async () => {
  const { ctx } = makeCtx({
    stream: async function* () {
      yield { type: 'finish', reason: { kind: 'max-tokens' } }
    },
  })
  const out = apply(ctx, withRoute(tmpdir()))
  const got = await out.service.ask({ prompt: 'x' })
  assert.equal(got, null)
  assert.match(out.service.lastAskNote, /max-tokens/)
})

test('a max-tokens finish that did produce text keeps the text', async () => {
  // Truncated output is still output. The old check would have discarded it
  // because the reason was not 'stop'.
  const { ctx } = makeCtx({
    stream: async function* () { yield* answerStream('{"ops":[', 'max-tokens') },
  })
  const out = apply(ctx, withRoute(tmpdir()))
  const got = await out.service.ask({ prompt: 'x' })
  assert.equal(got, '{"ops":[')
})

test('a tool-calls finish with no text is a normal empty answer, not an error', async () => {
  // An auxiliary call that asks for a tool has nothing to say; that is a
  // legitimate "no operations", not a failed run to retry forever.
  const { ctx } = makeCtx({
    stream: async function* () {
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
    },
  })
  const out = apply(ctx, withRoute(tmpdir()))
  const got = await out.service.ask({ prompt: 'x' })
  assert.equal(got, null)
  assert.equal(out.service.lastAskNote, '', 'no failure note for a legitimate empty answer')
})

test('an adapter that throws records the reason and rethrows', async () => {
  const { ctx } = makeCtx({
    stream: async function* () {
      yield { type: 'text-delta', text: 'partial' }
      throw new Error('upstream 403 forbidden')
    },
  })
  const out = apply(ctx, withRoute(tmpdir()))
  await assert.rejects(() => out.service.ask({ prompt: 'x' }), /403/)
  assert.match(out.service.lastAskNote, /403/)
})

test('with no route remembered and no registry, nothing is invented', async () => {
  const { ctx } = makeCtx({})
  const out = apply(ctx, { dataDir: tmpdir(), sessionsDir: tmpdir(), routes: false })
  const got = await out.service.ask({ prompt: 'x' })
  assert.equal(got, null)
  assert.match(out.service.lastAskNote, /no route/)
})

test('a background run discovers a route from the registry instead of waiting for a turn', async () => {
  // On a fresh boot there is no last route, so the first sweep had nothing to
  // call and every session failed. The registry is the answer.
  let seen = null
  const { ctx } = makeCtx({
    providers: [{ id: 'deepseek-official', name: 'DeepSeek' }],
    models: { 'deepseek-official': [{ id: 'deepseek-v4-flash' }] },
    stream: async function* (options) {
      seen = options
      yield* answerStream('{"ops":[]}')
    },
  })
  const out = apply(ctx, { dataDir: tmpdir(), sessionsDir: tmpdir(), routes: false })
  const got = await out.service.ask({ prompt: 'x' })
  assert.equal(got, '{"ops":[]}')
  assert.equal(seen.provider, 'deepseek-official')
  assert.equal(seen.model, 'deepseek-v4-flash')
})

test('a provider that advertises no models is skipped rather than guessed at', async () => {
  const { ctx } = makeCtx({
    providers: [{ id: 'empty', name: 'Empty' }, { id: 'full', name: 'Full' }],
    models: { empty: [], full: [{ id: 'm1' }] },
    stream: async function* (options) {
      assert.equal(options.provider, 'full', 'the empty provider was skipped')
      yield* answerStream('ok')
    },
  })
  const out = apply(ctx, { dataDir: tmpdir(), sessionsDir: tmpdir(), routes: false })
  assert.equal(await out.service.ask({ prompt: 'x' }), 'ok')
})

test('a discovered route that fails is not tried again for every session', async () => {
  // One bad guess must cost one call, not 64.
  let calls = 0
  const { ctx } = makeCtx({
    providers: [{ id: 'broken', name: 'Broken' }],
    models: { broken: [{ id: 'm' }] },
    stream: async function* () {
      calls += 1
      throw new Error('nope')
    },
  })
  const out = apply(ctx, { dataDir: tmpdir(), sessionsDir: tmpdir(), routes: false })
  await assert.rejects(() => out.service.ask({ prompt: 'x' }))
  const second = await out.service.ask({ prompt: 'x' })
  assert.equal(second, null, 'the second call does not retry the broken route')
  assert.equal(calls, 1, 'the provider was hit exactly once')
})

test('the turn event teaches the route, so a later run needs no discovery', async () => {
  // After one real turn the plugin knows which model the user was talking to.
  // A background run must reuse it rather than discovering — or, worse, failing.
  let seen = null
  const { ctx, handlers } = makeCtx({
    stream: async function* (options) { seen = options; yield* answerStream('ok') },
    providers: [{ id: 'discovered', name: 'D' }],
    models: { discovered: [{ id: 'dm' }] },
  })
  const out = apply(ctx, { dataDir: tmpdir(), sessionsDir: tmpdir(), routes: false })
  assert.equal(typeof handlers['agent/turn-stopping'], 'function', 'the turn event is subscribed')

  const agent = { session: { id: 's1', requestHeader: () => ({ config: { provider: 'taught', model: 'tm' } }) } }
  handlers['agent/turn-stopping']({ agent })

  assert.equal(await out.service.ask({ prompt: 'x' }), 'ok')
  assert.equal(seen.provider, 'taught', 'the route from the turn was reused')
  assert.equal(seen.model, 'tm')
})

test('the configured default model wins over registry discovery', async () => {
  // Discovery's first pick answered HTTP 404 on every call on this machine; the
  // user's configured default is by definition a route someone made work, so it
  // is asked first.
  let seen = null
  const sections = []
  const ctx = {
    effect: (fn) => (typeof fn === 'function' ? fn() : undefined),
    get: (name) => {
      if (name === 'agentDefaultModel') return { provider: 'xg', model: 'xg-deepseek-v4.1-flash-1017' }
      if (name === 'llm') {
        return {
          stream: async function* (o) { seen = o; yield* answerStream('ok') },
          listProviders: () => [{ id: 'deepseek-official', name: 'official' }],
          listModels: async () => [{ id: 'deepseek-v4-flash' }],
        }
      }
      return undefined
    },
    systemPrompt: { section: (s) => { sections.push(s); return () => {} } },
    tools: { register: () => () => {} },
    on: () => () => {},
  }
  const out = apply(ctx, { dataDir: tmpdir(), sessionsDir: tmpdir(), routes: false })
  assert.equal(await out.service.ask({ prompt: 'x' }), 'ok')
  assert.equal(seen.provider, 'xg', 'the configured provider, not the registry head')
  assert.equal(seen.model, 'xg-deepseek-v4.1-flash-1017')
})

test('a provider whose call fails is struck off and the next one is tried', async () => {
  // One bad guess must cost one call per provider, not one per session.
  const tried = []
  const ctx = {
    effect: (fn) => (typeof fn === 'function' ? fn() : undefined),
    get: (name) => {
      if (name === 'llm') {
        return {
          stream: async function* (o) {
            tried.push(o.provider)
            if (o.provider === 'broken') {
              yield { type: 'finish', reason: { kind: 'error', failure: { code: 'HTTP_404', message: 'Not Found' } } }
              return
            }
            yield* answerStream('ok')
          },
          listProviders: () => [{ id: 'broken', name: 'B' }, { id: 'works', name: 'W' }],
          listModels: async (p) => [{ id: `${p}-model` }],
        }
      }
      return undefined
    },
    systemPrompt: { section: () => () => {} },
    tools: { register: () => () => {} },
    on: () => () => {},
  }
  const out = apply(ctx, { dataDir: tmpdir(), sessionsDir: tmpdir(), routes: false })
  assert.equal(await out.service.ask({ prompt: 'x' }), null, 'the broken provider yields nothing')
  assert.match(out.service.lastAskNote, /404/)
  assert.equal(await out.service.ask({ prompt: 'x' }), 'ok', 'the next provider is used')
  assert.deepEqual(tried, ['broken', 'works'], 'the broken one was not retried')
})

test('the sessions directory defaults under DSH_HOME, not the cwd', () => {
  const saved = process.env.DSH_HOME
  try {
    process.env.DSH_HOME = path.join(os.tmpdir(), 'dsh-home-probe')
    assert.equal(defaultSessionsDir(), path.join(os.tmpdir(), 'dsh-home-probe', 'sessions'))
    assert.equal(DEFAULT_CONFIG.workBudget > 0, true)
    assert.equal(DEFAULT_CONFIG.standingBudget > 0, true)
  } finally {
    if (saved === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = saved
  }
})

/**
 * Sampling parameters.
 *
 * Android pins temperature 0.1 and a mid thinking level for this exact job:
 * it is extraction against a fixed schema, where variety is noise. Leaving both
 * unset meant a reasoning model could spend its whole output budget on thinking
 * and write nothing, which looks identical to a broken route.
 */
test('the consolidation call carries temperature and the configured effort', async () => {
  const seen = []
  const { ctx } = makeCtx({
    stream: async function* (options) { seen.push(options); yield* answerStream('{"ops":[]}') },
  })
  const cfg = { ...withRoute(tmpdir()), temperature: 0.1, reasoningEffort: 'medium' }
  const out = apply(ctx, cfg)
  await out.service.ask({ prompt: 'x' })

  assert.equal(seen.length, 1)
  assert.equal(seen[0].temperature, 0.1, 'temperature reaches the host call')
  assert.equal(seen[0].reasoningEffort, 'medium', 'effort reaches the host call')
})

test('an unset effort is omitted rather than sent as an empty string', async () => {
  const seen = []
  const { ctx } = makeCtx({
    stream: async function* (options) { seen.push(options); yield* answerStream('{"ops":[]}') },
  })
  const cfg = { ...withRoute(tmpdir()), temperature: 0, reasoningEffort: '' }
  const out = apply(ctx, cfg)
  await out.service.ask({ prompt: 'x' })

  assert.equal(seen[0].temperature, 0, 'temperature 0 is a real value and must survive')
  assert.equal('reasoningEffort' in seen[0], false, 'an empty effort must not be sent at all')
})

test('a model chosen in the panel is used by the next call, without a restart', async () => {
  // The reported defect this feature fixes: the consolidator used one fixed
  // model and changing it meant editing the deployment config and restarting.
  // The choice lives in a file and is read at call time, so the proof is two
  // calls in one process with a write between them.
  const seen = []
  const { ctx } = makeCtx({
    stream: async function* (options) { seen.push(options); yield* answerStream('{"ops":[]}') },
  })
  const cfg = { ...withRoute(tmpdir()), provider: 'config-p', model: 'config-m' }
  const out = apply(ctx, cfg)

  await out.service.ask({ prompt: 'x' })
  assert.equal(seen[0].provider, 'config-p')

  const saved = out.service.settings.write({ provider: 'panel-p', model: 'panel-m' })
  assert.equal(saved.ok, true)
  await out.service.ask({ prompt: 'x' })
  assert.equal(seen[1].provider, 'panel-p', 'the next call uses the new provider')
  assert.equal(seen[1].model, 'panel-m', 'the next call uses the new model')

  out.service.settings.write({ provider: '', model: '' })
  await out.service.ask({ prompt: 'x' })
  assert.equal(seen[2].provider, 'config-p', 'clearing the choice falls back to the install route')
})
