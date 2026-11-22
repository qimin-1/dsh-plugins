import test from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { LayaWorker, looksLikeOurs, DEFAULT_IDLE_MS } from '../lib/laya_warm.js'
import { DepgraphStore } from '../lib/store.js'
import { DepgraphService } from '../lib/service.js'

const realScript = path.resolve('tools/laya_classify.py')

/** A child process stand-in: real streams, scripted replies. */
function fakeSpawn() {
  const children = []
  const spawn = (file, args, options) => {
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    const stdin = new PassThrough()
    const listeners = new Map()
    const child = {
      pid: 4000 + children.length,
      stdout,
      stderr,
      stdin,
      killed: null,
      file,
      args,
      options,
      received: [],
      on(event, fn) {
        const list = listeners.get(event) || []
        list.push(fn)
        listeners.set(event, list)
        return this
      },
      emit(event, ...rest) {
        for (const fn of listeners.get(event) || []) fn(...rest)
      },
      kill(signal) {
        this.killed = signal
        queueMicrotask(() => this.emit('close', 0))
      },
      /** What the child sends back. */
      say(obj) {
        stdout.write((typeof obj === 'string' ? obj : JSON.stringify(obj)) + '\n')
      },
    }
    stdin.setEncoding('utf8')
    stdin.on('data', chunk => {
      for (const line of chunk.split('\n').filter(Boolean)) child.received.push(JSON.parse(line))
    })
    children.push(child)
    return child
  }
  return { spawn, children }
}

function workerWith(overrides = {}) {
  const fake = fakeSpawn()
  const worker = new LayaWorker({
    script: realScript,
    python: '/fake/python',
    idleMs: 10_000,
    timeoutMs: 500,
    spawn: fake.spawn,
    ...overrides,
  })
  return { worker, fake }
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

test('warm: the ready line makes the worker alive and records the load time', async () => {
  const { worker, fake } = workerWith()
  const warming = worker.warm()
  const child = fake.children[0]
  assert.deepEqual(child.args.slice(-1), ['--serve'], 'the resident mode must be requested')
  assert.equal(child.options.shell, false, 'never a shell')
  assert.equal(worker.alive, false, 'not alive before the ready line')
  child.say({ ready: true, ok: true, model: 'multilingual', load_ms: 4700 })
  const out = await warming
  assert.equal(out.ok, true)
  assert.equal(worker.alive, true)
  assert.equal(worker.loadMs, 4700)
  worker.dispose()
})

test('warm: a refused start is reported, and no second child is spawned on retry after success', async () => {
  const { worker, fake } = workerWith()
  const warming = worker.warm()
  fake.children[0].say({ ready: false, ok: false, error: 'checkpoint missing' })
  const out = await warming
  assert.equal(out.ok, false)
  assert.match(out.reason, /checkpoint missing/)
  assert.equal(worker.alive, false)
  assert.equal(fake.children.length, 1)
  worker.dispose()
})

test('warm: a bad interpreter or script path never spawns anything', async () => {
  const fake = fakeSpawn()
  const worker = new LayaWorker({ script: '/definitely/not/here.py', python: '/fake/python', spawn: fake.spawn })
  const out = await worker.warm()
  assert.equal(out.ok, false)
  assert.equal(fake.children.length, 0, 'validation happens before spawn')
})

test('run: requests are matched by id even when answers come back out of order', async () => {
  const { worker, fake } = workerWith()
  const warming = worker.warm()
  const child = fake.children[0]
  child.say({ ready: true, ok: true, load_ms: 100 })
  await warming

  const first = worker.run([{ id: 'a', text: 'x' }])
  const second = worker.run([{ id: 'b', text: 'y' }])
  await delay(5)
  assert.equal(child.received.length, 2, 'both requests were written')
  const [reqA, reqB] = child.received
  // answer the second one first
  child.say({ id: reqB.id, ok: true, model: 'm', results: [{ id: 'b', choice: 'c1', confidence: 0.9 }] })
  child.say({ id: reqA.id, ok: true, model: 'm', results: [{ id: 'a', choice: 'c0', confidence: 0.8 }] })
  const [ra, rb] = await Promise.all([first, second])
  assert.equal(ra.results[0].id, 'a')
  assert.equal(rb.results[0].id, 'b')
  assert.equal(worker.requests, 2)
  worker.dispose()
})

test('run: noise on stdout (library logs) is ignored, the protocol still parses', async () => {
  const { worker, fake } = workerWith()
  const warming = worker.warm()
  const child = fake.children[0]
  child.say('W1234 some library banner')
  child.say({ ready: true, ok: true, load_ms: 50 })
  await warming
  const pending = worker.run([{ id: 'a', text: 'x' }])
  await delay(5)
  child.say('another log line')
  child.say({ id: child.received[0].id, ok: true, results: [{ id: 'a', choice: 'c0' }] })
  const out = await pending
  assert.equal(out.ok, true)
  assert.equal(out.results.length, 1)
  worker.dispose()
})

test('run: a stuck request times out, fails, and takes the worker down', async () => {
  const { worker, fake } = workerWith({ timeoutMs: 40 })
  const warming = worker.warm()
  const child = fake.children[0]
  child.say({ ready: true, ok: true, load_ms: 10 })
  await warming
  const out = await worker.run([{ id: 'a', text: 'x' }])
  assert.equal(out.ok, false)
  assert.match(out.reason, /timed out/)
  assert.equal(child.killed, 'SIGTERM', 'a stuck worker is stopped, not left queueing')
  assert.equal(worker.alive, false)
})

test('run: a crash rejects the pending request instead of hanging forever', async () => {
  const { worker, fake } = workerWith()
  const warming = worker.warm()
  const child = fake.children[0]
  child.say({ ready: true, ok: true, load_ms: 10 })
  await warming
  const pending = worker.run([{ id: 'a', text: 'x' }])
  await delay(5)
  child.emit('close', 1)
  const out = await pending
  assert.equal(out.ok, false)
  assert.match(out.reason, /exited/)
  assert.equal(worker.alive, false)
})

test('idle: an unused worker shuts itself down, and the next run starts a new one', async () => {
  const { worker, fake } = workerWith({ idleMs: 25 })
  const warming = worker.warm()
  fake.children[0].say({ ready: true, ok: true, load_ms: 10 })
  await warming
  assert.equal(worker.alive, true)
  await delay(80)
  assert.equal(worker.alive, false, 'the idle timer must stop holding ~1.8 GB')
  assert.equal(fake.children[0].killed, 'SIGTERM')

  const warming2 = worker.warm()
  assert.equal(fake.children.length, 2, 'a killed worker is replaced on demand')
  fake.children[1].say({ ready: true, ok: true, load_ms: 12 })
  assert.equal((await warming2).ok, true)
  worker.dispose()
})

test('idle: touch() pushes the deadline out without starting anything new', async () => {
  const { worker, fake } = workerWith({ idleMs: 40 })
  const warming = worker.warm()
  fake.children[0].say({ ready: true, ok: true, load_ms: 10 })
  await warming
  await delay(25)
  worker.touch()
  await delay(25)
  assert.equal(worker.alive, true, 'the worker survived past its original deadline')
  await delay(60)
  assert.equal(worker.alive, false)
})

test('dispose: kills the worker and fails anything still pending', async () => {
  const { worker, fake } = workerWith()
  const warming = worker.warm()
  const child = fake.children[0]
  child.say({ ready: true, ok: true, load_ms: 10 })
  await warming
  const pending = worker.run([{ id: 'a', text: 'x' }])
  await delay(5)
  worker.dispose()
  const out = await pending
  assert.equal(out.ok, false)
  assert.equal(child.killed, 'SIGTERM')
  assert.equal(worker.alive, false)
})

test('warm: a failed start backs off instead of spawning on every call', async () => {
  const { worker, fake } = workerWith()
  const warming = worker.warm()
  fake.children[0].say({ ready: false, ok: false, error: 'checkpoint missing' })
  await warming
  assert.ok(worker.retryAfter > Date.now(), 'a failure arms the backoff')

  const again = await worker.warm()
  assert.equal(again.ok, false)
  assert.equal(again.backingOff, true)
  assert.equal(fake.children.length, 1, 'no second doomed process while backing off')

  // A successful start clears it, so a fixed install recovers immediately.
  worker.retryAfter = 0
  const retry = worker.warm()
  fake.children[1].say({ ready: true, ok: true, load_ms: 10 })
  assert.equal((await retry).ok, true)
  assert.equal(worker.retryAfter, 0)
  assert.equal(worker.failures, 0)
  worker.dispose()
})

test('looksLikeOurs: only a pid whose command line names our script and --serve is reaped', () => {
  const script = realScript
  const read = text => () => text
  assert.equal(looksLikeOurs(11, script, { readFile: read(`/usr/bin/python3\u0000-I\u0000${script}\u0000--serve\u0000`) }), true)
  assert.equal(looksLikeOurs(11, script, { readFile: read('/usr/bin/python3\u0000-I\u0000/other/script.py\u0000--serve\u0000') }), false,
    'a stale pidfile must not kill an unrelated process')
  assert.equal(looksLikeOurs(11, script, { readFile: () => { throw new Error('gone') } }), false)
  assert.equal(looksLikeOurs(0, script, { readFile: read('') }), false)
})

test('service: with the warm worker on, hint refreshes go through it instead of loading per batch', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'depgraph-warm-'))
  try {
    const store = new DepgraphStore({ dataDir: dir })
    store.saveGraph({ version: 1, nodes: [], edges: [], stats: {} })
    const service = new DepgraphService(store, { laya: { enabled: true, warm: true } })
    let calls = 0
    service.worker = {
      warm: async () => ({ ok: true }),
      touch() {},
      state: () => ({ alive: true }),
      run: async items => { calls += 1; return { ok: true, model: 'stub', results: items.map(i => ({ id: i.id, choice: 'c0', confidence: 0.9 })) } },
    }
    const meta = {
      nodeId: 'agent:x', name: 'codex', type: 'agent', situation: '删除实体时',
      options: [
        { code: 'rebind:endpoint:a', label: 'A', description: '', irreversible: false },
        { code: 'rebind:endpoint:b', label: 'B', description: '', irreversible: false },
        { code: 'keep', label: '先不动', description: '', irreversible: false },
      ],
    }
    const out = await service.refreshHints([meta])
    assert.equal(calls, 1, 'one request went to the resident worker')
    assert.equal(out.ok, true)
    assert.equal(service.hints.count(), 1)
    service.dispose()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('options: warm defaults on, and can be turned off with warm:false', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'depgraph-warmopt-'))
  try {
    const store = new DepgraphStore({ dataDir: dir })
    store.saveGraph({ version: 1, nodes: [], edges: [], stats: {} })
    const on = new DepgraphService(store, { laya: { enabled: true } })
    assert.equal(on.layaWarm, true)
    assert.equal(on.laya.idleMs, DEFAULT_IDLE_MS)
    assert.ok(on.layaWorker(), 'a worker exists when warming is on')
    const off = new DepgraphService(store, { laya: { enabled: true, warm: false } })
    assert.equal(off.layaWarm, false)
    assert.equal(off.layaWorker(), null, 'warming off means no resident process at all')
    const idle = new DepgraphService(store, { laya: { enabled: true, idleMs: 30000 } })
    assert.equal(idle.laya.idleMs, 30000)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
